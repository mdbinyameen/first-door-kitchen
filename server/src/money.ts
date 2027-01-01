import { randomUUID } from 'node:crypto'
import * as z from 'zod/v4'
import { action, ActionError, atomically, countHelp, hold, insert, londonTime, myKitchen, photo, type Context } from './actions.ts'
import { foodPence } from './discounts.ts'
import type { Row } from './db.ts'
import { costOf, id, name, pantry, some, stockId, unit } from './pantry.ts'
import { cleanJpeg } from './photo.ts'
import { stockRows } from './stock.ts'

const kinds = ['groceries', 'gas', 'packaging', 'travel', 'other'] as const
const pence = z.int().min(1).max(10_000_000)
const day = z.iso.date()
/** A wrong year would hide a cost from every report the seller looks at. */
function checkDay(c: Context, day: string) {
  const today = londonTime(c.now()).day
  if (day > today || Number(day.slice(0, 4)) < Number(today.slice(0, 4)) - 1) throw new ActionError('Check the date. It must be today or earlier, and not before last year.')
}

action('read_bill', 'kitchen', true, 'Read a photo of a grocery bill. Nothing is saved, and the photo is not kept. The seller must check every line before save_bill. A null amount was not printed on the bill.',
  { photo: photo.describe('A JPEG of the bill as base64, up to 1.5 MB') }, async (input, c) => {
    const k = await myKitchen(c)
    const picture = cleanJpeg(Buffer.from(input.photo, 'base64'))
    await countHelp(c)
    const stock = await stockRows(c.db, k.id)
    const { isBill, ...bill } = await c.readBill({ photo: picture, stock: stock.map(s => `${s.name} (${s.unit})`) })
    if (!isBill) throw new ActionError("That doesn't look like a bill. Try another photo.")
    const items = bill.items.filter(i => pence.safeParse(i.pricePence).success && name.safeParse(i.name).success).slice(0, 100)
      .map(i => ({ ...i, amount: some.safeParse(i.amount).success ? i.amount : null }))
    return {
      shop: bill.shop?.slice(0, 60) ?? null, day: day.safeParse(bill.day).success ? bill.day : null, items, totalPence: bill.totalPence,
      // Lets the app warn that a line was missed or misread.
      addsUp: bill.totalPence === null ? null : items.reduce((sum, i) => sum + i.pricePence, 0) === bill.totalPence,
    }
  })

action('save_bill', 'kitchen', false, 'Save a grocery bill the seller has checked: adds each item to stock with its latest price, and records the total as a groceries cost. Leave out household items.',
  { day, shop: z.string().trim().max(60).default(''), items: z.array(z.strictObject({ name, unit, amount: some, pricePence: pence })).min(1).max(100) },
  (input, c) => atomically(c, async c => {
    checkDay(c, input.day)
    const k = await myKitchen(c, hold)
    for (const item of input.items) {
      await c.db.run('UPDATE stock SET amount = amount + ?, pricePence = ?, priceAmount = ? WHERE id = ?', item.amount, item.pricePence, item.amount, await stockId(c, k.id, item))
    }
    const total = input.items.reduce((sum, i) => sum + i.pricePence, 0)
    await insert(c.db, 'costs', { id: randomUUID(), kitchenId: k.id, day: input.day, kind: 'groceries', note: input.shop, pence: total, createdAt: c.now().getTime() })
    return { pence: total }
  }))

action('add_cost', 'kitchen', false, 'Record a cost of running the kitchen, such as gas, packaging or travel.',
  { day, kind: z.enum(kinds), note: z.string().trim().max(60).default(''), pence }, async (input, c) => {
    checkDay(c, input.day)
    const costId = randomUUID()
    await insert(c.db, 'costs', { id: costId, kitchenId: (await myKitchen(c)).id, ...input, createdAt: c.now().getTime() })
    return { id: costId }
  })

action('remove_cost', 'kitchen', false, 'Remove a cost entered by mistake. Stock is not changed.', { costId: id }, async (input, c) => {
  if (!await c.db.run('DELETE FROM costs WHERE id = ? AND kitchenId = ?', input.costId, (await myKitchen(c)).id)) throw new ActionError('Cost not found.', 404)
  return { removed: true }
})

action('get_money', 'kitchen', true, "The seller's sales, costs, commission and profit for one month, and what each dish earned. Profit is sales minus commission and recorded costs. It leaves out Stripe's card fees and tax, so it is not an accountant's figure.",
  { month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month like 2027-01.').optional().describe('Defaults to this month') }, async (input, c) => {
    const k = await myKitchen(c)
    const month = input.month ?? londonTime(c.now()).day.slice(0, 7)
    const orders = await c.db.all("SELECT items, subtotalPence, discountPence, discountKind, totalPence, commissionPence FROM orders WHERE kitchenId = ? AND status = 'completed' AND dueDay LIKE ?", k.id, `${month}-%`)
    const costs = await c.db.all('SELECT id, day, kind, note, pence FROM costs WHERE kitchenId = ? AND day LIKE ? ORDER BY day DESC, createdAt DESC', k.id, `${month}-%`)
    const { recipes } = await pantry(c, k.id)
    const dishes = new Map<string, { name: string; portions: number; salesPence: number; ingredientsPence: number | null }>()
    // A discount is shared across the order's dishes by price.
    for (const i of orders.flatMap(o => (JSON.parse(o.items) as Row[]).map(i => ({ ...i, soldFor: i.pricePence * i.quantity * foodPence(o) / o.subtotalPence }) as Row))) {
      const recipe = recipes.find(r => r.dish.id === i.dishId)
      const cost = recipe?.items.length ? costOf(recipe.items) : null
      const d = dishes.get(i.dishId) ?? { name: i.name, portions: 0, salesPence: 0, ingredientsPence: null }
      d.portions += i.quantity; d.salesPence += i.soldFor
      d.ingredientsPence = cost === null ? null : Math.round(cost / recipe!.dish.recipePortions * d.portions)
      dishes.set(i.dishId, d)
    }
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
    const salesPence = sum(orders.map(o => o.totalPence)), commissionPence = sum(orders.map(o => o.commissionPence ?? 0)), costsPence = sum(costs.map(x => x.pence))
    return {
      month, orderCount: orders.length, salesPence, commissionPence, costsPence, profitPence: salesPence - commissionPence - costsPence,
      byKind: kinds.map(kind => ({ kind, pence: sum(costs.filter(x => x.kind === kind).map(x => x.pence)) })).filter(x => x.pence),
      dishes: [...dishes.values()].map(d => ({ ...d, salesPence: Math.round(d.salesPence) })).sort((a, b) => b.salesPence - a.salesPence),
      costs: costs as { id: string; day: string; kind: typeof kinds[number]; note: string; pence: number }[],
    }
  })
