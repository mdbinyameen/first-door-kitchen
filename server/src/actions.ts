import { randomUUID, randomBytes } from 'node:crypto'
import * as z from 'zod/v4'
import type { Draft } from './ai.ts'
import type { Db } from './db.ts'
import { cleanJpeg } from './photo.ts'

// Every feature is one action here. The app API, the MCP tools, the CLI and openapi.json are all generated from this list.

export type Scope = 'order' | 'kitchen' | 'admin'
export type User = { id: string; name: string; scopes: Scope[] }
export type Context = {
  db: Db
  user?: User
  baseUrl: string
  now: () => Date
  findPostcode: (postcode: string) => Promise<{ lat: number; lng: number }>
  writeDraft: (from: { photo?: Buffer; notes?: string }) => Promise<Draft>
}
export class ActionError extends Error {
  status: number
  constructor(message: string, status = 400) { super(message); this.status = status }
}

type Row = Record<string, any>
type Signed = Context & { user: User }
export type Action = {
  name: string
  description: string
  scope?: Scope
  readOnly: boolean
  input: z.ZodObject
  run: (input: any, context: Context) => unknown
}

export const actions: Action[] = []

function action<S extends z.ZodRawShape>(
  name: string, scope: Scope, readOnly: boolean, description: string, shape: S,
  run: (input: z.output<z.ZodObject<S>>, context: Signed) => unknown,
) {
  actions.push({ name, scope, readOnly, description, input: z.strictObject(shape), run: run as Action['run'] })
}
function publicAction<S extends z.ZodRawShape>(
  name: string, description: string, shape: S,
  run: (input: z.output<z.ZodObject<S>>, context: Context) => unknown,
) {
  actions.push({ name, readOnly: true, description, input: z.strictObject(shape), run: run as Action['run'] })
}

export const allergenNames = [
  'celery', 'gluten', 'crustaceans', 'eggs', 'fish', 'lupin', 'milk',
  'molluscs', 'mustard', 'nuts', 'peanuts', 'sesame', 'soya', 'sulphites',
] as const
const allergenAnswer = z.enum(['contains', 'may_contain', 'does_not_contain'])
const allergens = z.strictObject(
  Object.fromEntries(allergenNames.map(name => [name, allergenAnswer])) as Record<(typeof allergenNames)[number], typeof allergenAnswer>,
)

export const categories = {
  meals: 'Meals', bakery: 'Bakery', cakes: 'Cakes and pastries', chaat: 'Chaat and snacks', party: 'Party orders',
} as const
type Category = keyof typeof categories
const category = z.enum(Object.keys(categories) as Category[])
export const diets = ['vegetarian', 'vegan', 'halal'] as const
const photo = z.string().max(2_000_000).describe('A JPEG photo as base64, up to 1.5 MB. Location and other hidden details are removed. Leave out to keep the current photo.')

const id = z.string().min(1).max(64)
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour time, for example 17:30')
const text = (max: number) => z.string().trim().min(1).max(max)

export async function runAction(name: string, input: unknown, context: Context) {
  const found = actions.find(a => a.name === name)
  if (!found) throw new ActionError(`Unknown action: ${name}`, 404)
  if (found.scope && !context.user) throw new ActionError('Sign in first.', 401)
  if (found.scope && !context.user!.scopes.includes(found.scope)) {
    throw new ActionError(`This sign-in does not allow "${found.scope}" actions.`, 403)
  }
  const parsed = found.input.safeParse(input ?? {})
  if (!parsed.success) throw new ActionError(z.prettifyError(parsed.error))
  return found.run(parsed.data, context)
}

const get = (db: Db, sql: string, ...values: any[]) => db.prepare(sql).get(...values) as Row | undefined
const all = (db: Db, sql: string, ...values: any[]) => db.prepare(sql).all(...values) as Row[]
const run = (db: Db, sql: string, ...values: any[]) => db.prepare(sql).run(...values)

function insert(db: Db, table: string, row: Row) {
  const keys = Object.keys(row)
  run(db, `INSERT INTO ${table} (${keys}) VALUES (${keys.map(() => '?')})`, ...Object.values(row))
}
function update(db: Db, table: string, rowId: string, row: Row) {
  run(db, `UPDATE ${table} SET ${Object.keys(row).map(k => `${k} = ?`)} WHERE id = ?`, ...Object.values(row), rowId)
}
function atomically<T>(db: Db, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try { const result = work(); db.exec('COMMIT'); return result } catch (error) { db.exec('ROLLBACK'); throw error }
}

function notify(c: Context, userId: string, title: string, body: string, link: { orderId?: string; kitchenId?: string }) {
  insert(c.db, 'notifications', {
    id: randomUUID(), userId, title, body,
    orderId: link.orderId ?? null, kitchenId: link.kitchenId ?? null, createdAt: c.now().getTime(),
  })
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

// Sellers cook in private homes, so buyers get a point rounded to about 1 km. Distances use it too, or the home could be triangulated.
const approximate = (k: Row) => ({ lat: Math.round(k.lat * 100) / 100, lng: Math.round(k.lng * 100) / 100 })

export function londonTime(date: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(p => [p.type, p.value]))
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday),
    time: `${parts.hour}:${parts.minute}`,
  }
}

const photoUrl = (c: Context, photoId: string | null) => photoId ? `${c.baseUrl}/photos/${photoId}` : null
// shortcut: photos live in the database; move them to object storage when it passes a few gigabytes.
function replacePhoto(db: Db, data: Buffer, oldId?: string | null) {
  const photoId = randomUUID()
  run(db, 'INSERT INTO photos VALUES (?, ?)', photoId, data)
  if (oldId) run(db, 'DELETE FROM photos WHERE id = ?', oldId)
  return photoId
}

const dishView = (c: Context) => (d: Row) => ({
  id: d.id, name: d.name, photoUrl: photoUrl(c, d.photoId), category: d.category as Category, diets: JSON.parse(d.diets) as string[], description: d.description, pricePence: d.pricePence, ingredients: d.ingredients,
  allergens: JSON.parse(d.allergens), allergenDetail: d.allergenDetail, portionsPerDay: d.portionsPerDay, active: !!d.active,
})

function kitchenView(c: Context, k: Row, from?: { lat: number; lng: number }) {
  const area = approximate(k)
  const rating = get(c.db, 'SELECT AVG(rating) average, COUNT(*) count FROM reviews WHERE kitchenId = ?', k.id)!
  return {
    id: k.id, name: k.name, photoUrl: photoUrl(c, k.photoId), about: k.about, cuisine: k.cuisine,
    area: k.postcode.split(' ')[0], approximateLocation: area,
    distanceKm: from ? Math.round(distanceKm(from, area) * 10) / 10 : null,
    openDays: JSON.parse(k.openDays), openFrom: k.openFrom, openTo: k.openTo, noticeHours: k.noticeHours,
    offersDelivery: !!k.offersDelivery, deliveryRadiusKm: k.deliveryRadiusKm,
    deliveryFeePence: k.deliveryFeePence, minimumOrderPence: k.minimumOrderPence,
    documentsProvided: !!k.registrationRef, rating: rating.average, reviewCount: rating.count,
    following: !!c.user && !!get(c.db, 'SELECT 1 FROM follows WHERE userId = ? AND kitchenId = ?', c.user.id, k.id),
  }
}

function orderView(c: Context, o: Row, viewer: 'buyer' | 'seller') {
  const k = get(c.db, 'SELECT * FROM kitchens WHERE id = ?', o.kitchenId)!
  const accepted = ['accepted', 'cooking', 'ready', 'out_for_delivery'].includes(o.status)
  return {
    id: o.id, kitchenId: k.id, kitchenName: k.name, kitchenPhotoUrl: photoUrl(c, k.photoId), status: o.status, payment: o.payment,
    fulfilment: o.fulfilment, dueAt: o.dueAt, items: JSON.parse(o.items),
    subtotalPence: o.subtotalPence, deliveryFeePence: o.deliveryFeePence, totalPence: o.totalPence,
    note: o.note, allergyNote: o.allergyNote, reason: o.reason,
    paymentUrl: viewer === 'buyer' && o.status === 'awaiting_payment' ? `${c.baseUrl}/pay/${o.payToken}` : null,
    pickup: viewer === 'buyer' && accepted && o.fulfilment === 'pickup'
      ? { address: `${k.address}, ${k.postcode}`, lat: k.lat, lng: k.lng } : null,
    courier: o.status === 'out_for_delivery' && o.courierAt
      ? { lat: o.courierLat, lng: o.courierLng, updatedAt: o.courierAt } : null,
    buyerName: viewer === 'seller' ? get(c.db, 'SELECT name FROM users WHERE id = ?', o.buyerId)!.name : null,
    deliveryAddress: o.deliveryAddress,
    reviewed: !!get(c.db, 'SELECT 1 FROM reviews WHERE orderId = ?', o.id),
  }
}

function buyerOrder(c: Signed, orderId: string) {
  const order = get(c.db, 'SELECT * FROM orders WHERE id = ? AND buyerId = ?', orderId, c.user.id)
  if (!order) throw new ActionError('Order not found.', 404)
  return order
}
function myKitchen(c: Signed) {
  const kitchen = get(c.db, 'SELECT * FROM kitchens WHERE ownerId = ?', c.user.id)
  if (!kitchen) throw new ActionError('You have no kitchen yet. Create one with save_kitchen.', 404)
  return kitchen
}
function kitchenOrder(c: Signed, orderId: string) {
  const order = get(c.db, "SELECT * FROM orders WHERE id = ? AND kitchenId = ? AND status != 'awaiting_payment'", orderId, myKitchen(c).id)
  if (!order) throw new ActionError('Order not found.', 404)
  return order
}
function liveKitchen(c: Context, kitchenId: string) {
  const today = londonTime(c.now()).day
  const kitchen = get(c.db, "SELECT * FROM kitchens WHERE id = ? AND status = 'live' AND documentsExpire >= ?", kitchenId, today)
  if (!kitchen) throw new ActionError('Kitchen not found or not taking orders.', 404)
  return kitchen
}

publicAction('search_kitchens',
  'Find home kitchens near a UK postcode or a latitude/longitude, nearest first: meals, bakery, cakes, chaat and party orders, with vegan, vegetarian and halal filters. Returns matching dishes with allergens and prices in pence. Locations are approximate because sellers cook at home.',
  {
    postcode: z.string().max(10).optional(), lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional(),
    query: z.string().max(100).optional().describe('Words to find in the dish, cuisine or kitchen, for example "halal biryani"'),
    category: category.optional().describe(Object.entries(categories).map(([key, label]) => `${key} = ${label}`).join(', ')),
    diets: z.array(z.enum(diets)).default([]).describe('Only dishes the seller labels with all of these'),
    radiusKm: z.number().positive().max(50).default(8),
    deliveryOnly: z.boolean().default(false),
    avoidAllergens: z.array(z.enum(allergenNames)).default([]).describe('Hide dishes the seller marked as containing or possibly containing these'),
  },
  async (input, c) => {
    const from = input.postcode ? await c.findPostcode(input.postcode)
      : input.lat !== undefined && input.lng !== undefined ? { lat: input.lat, lng: input.lng } : undefined
    if (!from) throw new ActionError('Give a postcode, or both lat and lng.')
    const words = input.query?.toLowerCase().split(/\s+/).filter(Boolean) ?? []
    return {
      // shortcut: scans all live kitchens; add a geographic index at a few thousand kitchens.
      kitchens: all(c.db, "SELECT * FROM kitchens WHERE status = 'live' AND documentsExpire >= ?", londonTime(c.now()).day)
        .map(k => {
          const dishes = all(c.db, 'SELECT * FROM dishes WHERE kitchenId = ? AND active = 1', k.id).map(dishView(c))
            .filter(d => {
              const text = `${k.name} ${k.cuisine} ${d.name} ${d.description} ${categories[d.category]} ${d.diets.join(' ')}`.toLowerCase()
              return words.every(word => text.includes(word))
            })
            .filter(d => (!input.category || d.category === input.category) && input.diets.every(diet => d.diets.includes(diet)))
            .filter(d => input.avoidAllergens.every(a => d.allergens[a] === 'does_not_contain'))
          return { ...kitchenView(c, k, from), dishes }
        })
        .filter(k => k.dishes.length && k.distanceKm! <= input.radiusKm
          && (!input.deliveryOnly || (k.offersDelivery && k.distanceKm! <= k.deliveryRadiusKm)))
        .sort((a, b) => a.distanceKm! - b.distanceKm!),
      allergenWarning: 'Allergen answers come from the seller. Home kitchens carry a cross-contamination risk.',
    }
  })

publicAction('get_kitchen', 'Get one kitchen with its full menu, allergens, opening days (0 = Sunday), notice period and recent reviews.',
  { kitchenId: id },
  (input, c) => {
    const k = liveKitchen(c, input.kitchenId)
    return {
      ...kitchenView(c, k),
      dishes: all(c.db, 'SELECT * FROM dishes WHERE kitchenId = ? AND active = 1', k.id).map(dishView(c)),
      reviews: all(c.db, 'SELECT rating, comment FROM reviews WHERE kitchenId = ? ORDER BY rowid DESC LIMIT 20', k.id),
    }
  })

action('place_order', 'order', false,
  'Reserve dishes for a date and time. Returns the order with a paymentUrl. The order only reaches the kitchen after the buyer opens paymentUrl and pays, so always give them that link. Confirm items, allergens, time and total with the buyer first. Unpaid orders lapse after 30 minutes.',
  {
    kitchenId: id,
    items: z.array(z.strictObject({ dishId: id, quantity: z.int().min(1).max(100) })).min(1).max(30),
    fulfilment: z.enum(['pickup', 'delivery']),
    dueAt: z.iso.datetime({ offset: true }).describe('Pickup or delivery time, ISO 8601 with offset'),
    deliveryAddress: text(300).optional(), deliveryPostcode: z.string().max(10).optional(),
    allergyNote: text(500).optional().describe("The buyer's own allergies. The seller must confirm these to accept."),
    note: text(500).optional(),
  },
  async (input, c) => {
    const k = liveKitchen(c, input.kitchenId)
    const due = new Date(input.dueAt)
    const local = londonTime(due)
    if (due.getTime() < c.now().getTime() + k.noticeHours * 3600_000) {
      throw new ActionError(`${k.name} needs ${k.noticeHours} hours' notice.`)
    }
    if (due.getTime() > c.now().getTime() + 90 * 86400_000) throw new ActionError('Orders open 90 days ahead.')
    if (!JSON.parse(k.openDays).includes(local.weekday) || local.time < k.openFrom || local.time > k.openTo) {
      throw new ActionError(`${k.name} is not open then. See openDays, openFrom and openTo (UK time).`)
    }
    let address: string | null = null
    if (input.fulfilment === 'delivery') {
      if (!k.offersDelivery) throw new ActionError(`${k.name} is pickup only.`)
      if (!input.deliveryAddress || !input.deliveryPostcode) throw new ActionError('Delivery needs deliveryAddress and deliveryPostcode.')
      const to = await c.findPostcode(input.deliveryPostcode)
      if (distanceKm(approximate(k), to) > k.deliveryRadiusKm) throw new ActionError(`${k.name} does not deliver that far.`)
      address = `${input.deliveryAddress}, ${input.deliveryPostcode.toUpperCase()}`
    }
    return atomically(c.db, () => {
      const wanted = new Map<string, number>()
      for (const item of input.items) wanted.set(item.dishId, (wanted.get(item.dishId) ?? 0) + item.quantity)
      const reserved = all(c.db,
        `SELECT items FROM orders WHERE kitchenId = ? AND dueDay = ? AND status NOT IN ('rejected', 'cancelled')
         AND (status != 'awaiting_payment' OR createdAt > ?)`, k.id, local.day, c.now().getTime() - payWithinMs,
      ).flatMap(o => JSON.parse(o.items) as Row[])
      const items = [...wanted].map(([dishId, quantity]) => {
        const d = get(c.db, 'SELECT * FROM dishes WHERE id = ? AND kitchenId = ? AND active = 1', dishId, k.id)
        if (!d) throw new ActionError('A dish is no longer on the menu.')
        const left = d.portionsPerDay - reserved.filter(r => r.dishId === dishId).reduce((sum, r) => sum + r.quantity, 0)
        if (quantity > left) throw new ActionError(`Only ${Math.max(0, left)} portions of ${d.name} left for that day.`)
        // Copied, so later menu edits never change what this buyer was shown.
        return { dishId, name: d.name, quantity, pricePence: d.pricePence, ingredients: d.ingredients, allergens: JSON.parse(d.allergens), allergenDetail: d.allergenDetail, diets: JSON.parse(d.diets) }
      })
      const subtotalPence = items.reduce((sum, i) => sum + i.pricePence * i.quantity, 0)
      if (subtotalPence < k.minimumOrderPence) throw new ActionError(`Minimum order is £${(k.minimumOrderPence / 100).toFixed(2)}.`)
      const deliveryFeePence = address ? k.deliveryFeePence : 0
      const order = {
        id: randomUUID(), buyerId: c.user.id, kitchenId: k.id, status: 'awaiting_payment', payment: 'unpaid',
        payToken: randomBytes(32).toString('base64url'), fulfilment: input.fulfilment, dueAt: due.toISOString(), dueDay: local.day,
        deliveryAddress: address, note: input.note ?? null, allergyNote: input.allergyNote ?? null, items: JSON.stringify(items),
        subtotalPence, deliveryFeePence, totalPence: subtotalPence + deliveryFeePence, createdAt: c.now().getTime(),
      }
      insert(c.db, 'orders', order)
      return orderView(c, get(c.db, 'SELECT * FROM orders WHERE id = ?', order.id)!, 'buyer')
    })
  })

const payWithinMs = 30 * 60_000

/** Not an action: only the payment page may call this, so an assistant cannot mark its own order as paid. */
export function payOrder(c: Context, payToken: string) {
  const order = get(c.db, 'SELECT * FROM orders WHERE payToken = ?', payToken)
  if (!order) throw new ActionError('Payment link not found.', 404)
  if (order.payment === 'paid') return
  if (order.status !== 'awaiting_payment' || order.createdAt <= c.now().getTime() - payWithinMs) {
    throw new ActionError('This payment link has expired. Place the order again.', 410)
  }
  const kitchen = liveKitchen(c, order.kitchenId)
  atomically(c.db, () => {
    update(c.db, 'orders', order.id, { status: 'placed', payment: 'paid' })
    notify(c, kitchen.ownerId, 'New order', `£${(order.totalPence / 100).toFixed(2)} for ${order.dueDay}. Accept or decline it.`, { orderId: order.id })
  })
}
export function orderForPayment(c: Context, payToken: string) {
  const order = get(c.db, 'SELECT * FROM orders WHERE payToken = ?', payToken)
  if (!order) throw new ActionError('Payment link not found.', 404)
  return orderView(c, order, 'buyer')
}

action('list_my_orders', 'order', true, "List the signed-in buyer's orders, newest first, with live status.", {},
  (_, c) => ({ orders: all(c.db, 'SELECT * FROM orders WHERE buyerId = ? ORDER BY createdAt DESC LIMIT 100', c.user.id).map(o => orderView(c, o, 'buyer')) }))

action('get_order', 'order', true, 'Track one order: status, pickup address once accepted, and live delivery position while it is on the way.',
  { orderId: id }, (input, c) => orderView(c, buyerOrder(c, input.orderId), 'buyer'))

action('cancel_order', 'order', false, 'Cancel an order before the kitchen accepts it. A paid order is refunded.',
  { orderId: id }, (input, c) => {
    const order = buyerOrder(c, input.orderId)
    if (!['awaiting_payment', 'placed'].includes(order.status)) throw new ActionError('The kitchen has already accepted this order, so it cannot be cancelled here.')
    update(c.db, 'orders', order.id, { status: 'cancelled', payment: order.payment === 'paid' ? 'refunded' : 'unpaid' })
    if (order.status === 'placed') {
      notify(c, get(c.db, 'SELECT ownerId FROM kitchens WHERE id = ?', order.kitchenId)!.ownerId, 'Order cancelled', `The order for ${order.dueDay} was cancelled.`, { orderId: order.id })
    }
    return orderView(c, buyerOrder(c, order.id), 'buyer')
  })

action('follow_kitchen', 'order', false, 'Follow or unfollow a kitchen. Followers get its last-call alerts.',
  { kitchenId: id, follow: z.boolean() }, (input, c) => {
    if (input.follow) run(c.db, 'INSERT OR IGNORE INTO follows VALUES (?, ?)', c.user.id, liveKitchen(c, input.kitchenId).id)
    else run(c.db, 'DELETE FROM follows WHERE userId = ? AND kitchenId = ?', c.user.id, input.kitchenId)
    return { following: input.follow }
  })

action('list_notifications', 'order', true, 'List order updates and last-call alerts, newest first.', {},
  (_, c) => ({ notifications: all(c.db, 'SELECT id, title, body, orderId, kitchenId, createdAt FROM notifications WHERE userId = ? ORDER BY createdAt DESC, rowid DESC LIMIT 50', c.user.id) }))

action('review_order', 'order', false, 'Rate a completed order from 1 to 5.',
  { orderId: id, rating: z.int().min(1).max(5), comment: z.string().trim().max(1000).default('') }, (input, c) => {
    const order = buyerOrder(c, input.orderId)
    if (order.status !== 'completed') throw new ActionError('You can review an order once it is completed.')
    if (get(c.db, 'SELECT 1 FROM reviews WHERE orderId = ?', order.id)) throw new ActionError('You already reviewed this order.')
    insert(c.db, 'reviews', { orderId: order.id, kitchenId: order.kitchenId, rating: input.rating, comment: input.comment })
    return { reviewed: true }
  })

action('report_kitchen', 'order', false, 'Report a food safety, allergen or conduct problem to First Door Kitchen staff.',
  { kitchenId: id, reason: text(1000) }, (input, c) => {
    if (!get(c.db, 'SELECT 1 FROM kitchens WHERE id = ?', input.kitchenId)) throw new ActionError('Kitchen not found.', 404)
    insert(c.db, 'reports', { id: randomUUID(), userId: c.user.id, kitchenId: input.kitchenId, reason: input.reason, createdAt: c.now().getTime() })
    return { reported: true }
  })

action('get_my_kitchen', 'kitchen', true, "Get the seller's own kitchen: status, settings, full menu, order counts and sales.", {},
  (_, c) => {
    const k = myKitchen(c)
    const totals = get(c.db, "SELECT COUNT(*) orderCount, COALESCE(SUM(totalPence), 0) salesPence FROM orders WHERE kitchenId = ? AND status = 'completed'", k.id)!
    return {
      ...kitchenView(c, k), status: k.status, address: k.address, postcode: k.postcode,
      documentsExpire: k.documentsExpire, orderCount: totals.orderCount, salesPence: totals.salesPence,
      followerCount: get(c.db, 'SELECT COUNT(*) count FROM follows WHERE kitchenId = ?', k.id)!.count,
      dishes: all(c.db, 'SELECT * FROM dishes WHERE kitchenId = ?', k.id).map(dishView(c)),
    }
  })

action('save_kitchen', 'kitchen', false,
  'Create or replace the seller\'s kitchen settings. For weekend-only sellers use openDays [0,6]; for party orders set a long noticeHours and a minimum order. Changing the address needs a new document check.',
  {
    photo: photo.optional(), name: text(80), about: text(1000), cuisine: text(60), address: text(200), postcode: z.string().max(10),
    openDays: z.array(z.int().min(0).max(6)).min(1).max(7).describe('0 = Sunday to 6 = Saturday'),
    openFrom: time, openTo: time, noticeHours: z.int().min(0).max(720),
    offersDelivery: z.boolean(), deliveryRadiusKm: z.number().min(0).max(30).default(0),
    deliveryFeePence: z.int().min(0).max(5000).default(0), minimumOrderPence: z.int().min(0).max(100000).default(0),
  },
  async ({ photo, ...input }, c) => {
    if (input.openFrom >= input.openTo) throw new ActionError('openTo must be later than openFrom.')
    if (input.offersDelivery && input.deliveryRadiusKm <= 0) throw new ActionError('Set a delivery radius.')
    const picture = photo && cleanJpeg(Buffer.from(photo, 'base64'))
    const place = await c.findPostcode(input.postcode)
    const row = {
      ...input, ...place, postcode: input.postcode.toUpperCase().replace(/\s/g, '').replace(/(...)$/, ' $1'),
      openDays: JSON.stringify([...new Set(input.openDays)]), offersDelivery: Number(input.offersDelivery),
    }
    atomically(c.db, () => {
      const existing = get(c.db, 'SELECT * FROM kitchens WHERE ownerId = ?', c.user.id)
      const all = { ...row, ...(picture && { photoId: replacePhoto(c.db, picture, existing?.photoId) }) }
      if (!existing) return insert(c.db, 'kitchens', { id: randomUUID(), ownerId: c.user.id, ...all })
      const moved = existing.address !== row.address || existing.postcode !== row.postcode
      update(c.db, 'kitchens', existing.id, moved && existing.status !== 'suspended'
        ? { ...all, status: 'draft', registrationRef: null } : all)
    })
    const saved = myKitchen(c)
    return { id: saved.id, status: saved.status }
  })

action('submit_kitchen_documents', 'kitchen', false,
  'Send council registration, food hygiene certificate and insurance references for checking. The kitchen goes live after staff approve them.',
  { registrationRef: text(100), hygieneCertificateRef: text(100), insuranceRef: text(100), documentsExpire: z.iso.date().describe('Earliest expiry date'),
    sellerIsResponsible: z.literal(true).describe('The seller confirms they are the food business and are responsible for food safety and allergen accuracy') },
  ({ sellerIsResponsible: _, ...documents }, c) => {
    const k = myKitchen(c)
    if (k.status === 'suspended') throw new ActionError('This kitchen is suspended. Contact support.', 403)
    if (documents.documentsExpire <= londonTime(c.now()).day) throw new ActionError('These documents have expired.')
    update(c.db, 'kitchens', k.id, { ...documents, status: 'pending' })
    return { status: 'pending' }
  })

action('draft_dish', 'kitchen', true,
  "Write a draft listing from the seller's photo, their own words, or both. Nothing is saved. Ingredients may be incomplete and allergensToCheck are only reminders: the seller must check the draft and answer every allergen before save_dish.",
  { photo: photo.optional(), notes: text(1000).optional().describe('What the seller says about the dish, including price and portions if they want those filled in') },
  async (input, c) => {
    if (!input.photo && !input.notes) throw new ActionError('Add a photo or a few words about the dish.')
    myKitchen(c)
    const picture = input.photo && cleanJpeg(Buffer.from(input.photo, 'base64'))
    // Each draft costs money, so one account cannot run up the bill.
    if (get(c.db, 'SELECT COUNT(*) count FROM drafts WHERE userId = ? AND createdAt > ?', c.user.id, c.now().getTime() - 86400_000)!.count >= 30) {
      throw new ActionError('You have used writing help 30 times today. You can fill in the form yourself.', 429)
    }
    insert(c.db, 'drafts', { userId: c.user.id, createdAt: c.now().getTime() })
    const { isFood, ...draft } = await c.writeDraft({ photo: picture || undefined, notes: input.notes })
    if (!isFood) throw new ActionError("That doesn't look like food. Try another photo.")
    const within = (value: number | null, min: number, max: number) => value !== null && value >= min && value <= max ? value : null
    return {
      ...draft, name: draft.name.slice(0, 80), description: draft.description.slice(0, 500), ingredients: draft.ingredients.slice(0, 2000),
      pricePence: within(draft.pricePence, 50, 100000), portionsPerDay: within(draft.portionsPerDay, 1, 1000),
    }
  })

const animalAllergens = { vegetarian: ['fish', 'crustaceans', 'molluscs'], vegan: ['fish', 'crustaceans', 'molluscs', 'milk', 'eggs'], halal: [] } as const

action('save_dish', 'kitchen', false,
  'Add a dish, or replace one by passing dishId. All 14 allergens must be answered by the seller every time. Never guess or infer an allergen answer: ask the seller.',
  {
    dishId: id.optional(), name: text(80), description: text(500), pricePence: z.int().min(50).max(100000),
    ingredients: text(2000), allergens, photo: photo.optional(), category: category.default('meals'),
    diets: z.array(z.enum(diets)).default([]).describe('Only labels the seller confirms. Never infer halal, vegan or vegetarian.'),
    allergenDetail: z.string().trim().max(300).default('').describe('Which cereals or nuts, for example "wheat; almond". Required when gluten or nuts is not does_not_contain.'),
    noAllergensConfirmed: z.boolean().default(false).describe('Must be true when every answer is does_not_contain'),
    portionsPerDay: z.int().min(1).max(1000),
  },
  ({ dishId, noAllergensConfirmed, photo, ...input }, c) => {
    const k = myKitchen(c)
    for (const diet of input.diets) {
      const clash = animalAllergens[diet].find(a => input.allergens[a] === 'contains')
      if (clash) throw new ActionError(`A ${diet} dish can't contain ${clash}. Change the label or the allergen answer.`)
    }
    const labels = new Set<string>(input.diets)
    if (labels.has('vegan')) labels.add('vegetarian')
    const picture = photo && cleanJpeg(Buffer.from(photo, 'base64'))
    if ((input.allergens.gluten !== 'does_not_contain' || input.allergens.nuts !== 'does_not_contain') && !input.allergenDetail) {
      throw new ActionError('Say which cereals or nuts in allergenDetail, for example "wheat; almond".')
    }
    if (Object.values(input.allergens).every(a => a === 'does_not_contain') && !noAllergensConfirmed) {
      throw new ActionError('Confirm that this dish contains none of the 14 allergens (noAllergensConfirmed).')
    }
    const savedId = dishId ?? randomUUID()
    atomically(c.db, () => {
      const existing = dishId && get(c.db, 'SELECT photoId FROM dishes WHERE id = ? AND kitchenId = ?', dishId, k.id)
      if (dishId && !existing) throw new ActionError('Dish not found.', 404)
      const row = {
        ...input, allergens: JSON.stringify(input.allergens), diets: JSON.stringify([...labels]),
        ...(picture && { photoId: replacePhoto(c.db, picture, existing ? existing.photoId : null) }),
      }
      if (existing) update(c.db, 'dishes', savedId, row)
      else insert(c.db, 'dishes', { id: savedId, kitchenId: k.id, ...row })
    })
    return dishView(c)(get(c.db, 'SELECT * FROM dishes WHERE id = ?', savedId)!)
  })

action('set_dish_active', 'kitchen', false, 'Show or hide a dish on the menu.', { dishId: id, active: z.boolean() }, (input, c) => {
  const changed = run(c.db, 'UPDATE dishes SET active = ? WHERE id = ? AND kitchenId = ?', Number(input.active), input.dishId, myKitchen(c).id)
  if (!changed.changes) throw new ActionError('Dish not found.', 404)
  return { active: input.active }
})

action('list_kitchen_orders', 'kitchen', true, "List paid orders for the seller's kitchen, soonest first, including allergy notes.",
  { includeFinished: z.boolean().default(false) }, (input, c) => ({
    orders: all(c.db, `SELECT * FROM orders WHERE kitchenId = ? AND status != 'awaiting_payment' AND NOT (status = 'cancelled' AND payment = 'unpaid')
      ${input.includeFinished ? '' : "AND status NOT IN ('completed', 'rejected', 'cancelled')"} ORDER BY dueAt LIMIT 200`, myKitchen(c).id)
      .map(o => orderView(c, o, 'seller')),
  }))

action('respond_to_order', 'kitchen', false,
  'Accept or decline a new order. Declining refunds the buyer. If the order has an allergyNote, the seller must read it and confirm they can meet it (allergyConfirmed).',
  { orderId: id, accept: z.boolean(), allergyConfirmed: z.boolean().default(false), reason: text(300).optional() }, (input, c) => {
    const order = kitchenOrder(c, input.orderId)
    if (order.status !== 'placed') throw new ActionError('This order was already answered.')
    if (input.accept && order.allergyNote && !input.allergyConfirmed) {
      throw new ActionError(`The buyer has an allergy: "${order.allergyNote}". Confirm you can meet it, or decline.`)
    }
    update(c.db, 'orders', order.id, input.accept ? { status: 'accepted' }
      : { status: 'rejected', payment: 'refunded', reason: input.reason ?? null })
    notify(c, order.buyerId, input.accept ? 'Order accepted' : 'Order declined',
      input.accept ? `Your order for ${order.dueDay} is confirmed.` : 'The kitchen could not take this order. You will be refunded.', { orderId: order.id })
    return orderView(c, kitchenOrder(c, order.id), 'seller')
  })

const nextStatus: Record<string, string[]> = {
  accepted: ['cooking'], cooking: ['ready'], ready: ['out_for_delivery', 'completed'], out_for_delivery: ['completed'],
}
action('update_order_status', 'kitchen', false, 'Move an accepted order forward: cooking, ready, out_for_delivery (delivery orders only), completed.',
  { orderId: id, status: z.enum(['cooking', 'ready', 'out_for_delivery', 'completed']) }, (input, c) => {
    const order = kitchenOrder(c, input.orderId)
    const allowed = (nextStatus[order.status] ?? []).filter(s => s !== (order.fulfilment === 'pickup' ? 'out_for_delivery' : order.status === 'ready' ? 'completed' : ''))
    if (!allowed.includes(input.status)) throw new ActionError(`This order is ${order.status}. Next step: ${allowed.join(' or ') || 'none'}.`)
    update(c.db, 'orders', order.id, input.status === 'completed'
      ? { status: 'completed', courierLat: null, courierLng: null, courierAt: null } : { status: input.status })
    const messages = {
      cooking: 'Your food is being cooked.', ready: order.fulfilment === 'pickup' ? 'Your order is ready to collect.' : 'Your order is packed.',
      out_for_delivery: 'Your order is on its way.', completed: 'Enjoy your meal. You can leave a review.',
    }
    notify(c, order.buyerId, 'Order update', messages[input.status], { orderId: order.id })
    return orderView(c, kitchenOrder(c, order.id), 'seller')
  })

action('share_delivery_location', 'kitchen', false, "Send the seller's current position to the buyer while an order is out for delivery.",
  { orderId: id, lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }, (input, c) => {
    const order = kitchenOrder(c, input.orderId)
    if (order.status !== 'out_for_delivery') throw new ActionError('Location is only shared while an order is out for delivery.')
    update(c.db, 'orders', order.id, { courierLat: input.lat, courierLng: input.lng, courierAt: c.now().toISOString() })
    return { shared: true }
  })

action('send_last_call', 'kitchen', false, 'Alert followers that ordering closes soon. Limited to one every 24 hours.',
  { message: text(200) }, (input, c) => {
    const k = liveKitchen(c, myKitchen(c).id)
    if (get(c.db, 'SELECT 1 FROM lastCalls WHERE kitchenId = ? AND sentAt > ?', k.id, c.now().getTime() - 86400_000)) {
      throw new ActionError('You can send one last call every 24 hours.', 429)
    }
    return atomically(c.db, () => {
      insert(c.db, 'lastCalls', { kitchenId: k.id, sentAt: c.now().getTime() })
      const followers = all(c.db, 'SELECT userId FROM follows WHERE kitchenId = ?', k.id)
      for (const f of followers) notify(c, f.userId, `Last call from ${k.name}`, input.message, { kitchenId: k.id })
      return { sentTo: followers.length }
    })
  })

action('list_kitchens_for_review', 'admin', true, 'Staff: list kitchens waiting for a document check, and all buyer reports.', {}, (_, c) => ({
  kitchens: all(c.db, "SELECT id, name, address, postcode, registrationRef, hygieneCertificateRef, insuranceRef, documentsExpire FROM kitchens WHERE status = 'pending'"),
  reports: all(c.db, 'SELECT * FROM reports ORDER BY createdAt DESC LIMIT 200'),
}))

action('review_kitchen', 'admin', false, 'Staff: approve a pending kitchen, send it back, or suspend one.',
  { kitchenId: id, decision: z.enum(['approve', 'return', 'suspend']), message: text(500) }, (input, c) => {
    const k = get(c.db, 'SELECT * FROM kitchens WHERE id = ?', input.kitchenId)
    if (!k) throw new ActionError('Kitchen not found.', 404)
    if (input.decision === 'approve' && (k.status === 'draft' || k.status === 'live' || !k.registrationRef)) {
      throw new ActionError('Only a kitchen with submitted documents can be approved.')
    }
    const status = { approve: 'live', return: 'draft', suspend: 'suspended' }[input.decision]
    update(c.db, 'kitchens', k.id, { status })
    notify(c, k.ownerId, { live: 'Your kitchen is live', draft: 'Documents need changes', suspended: 'Kitchen suspended' }[status]!, input.message, { kitchenId: k.id })
    return { status }
  })
