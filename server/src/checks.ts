import * as z from 'zod/v4'
import { accepted, action, ActionError, atomically, day, hold, id, insert, londonTime, myKitchen, notify, notifyStaff, photo, ratingLabel, text, update, type Context } from './actions.ts'
import type { Row } from './db.ts'
import { rewardInviter } from './discounts.ts'
import { cleanJpeg } from './photo.ts'

// Test servers can exercise the automatic path. Real sellers always need staff approval.
const manualReview = (c: Context) => process.env.NODE_ENV === 'production' || !!c.payments || process.env.NEARMADE_AUTO_APPROVE !== '1'
const reviewNote = 'Staff need to review your documents.'

/** One entry in the public Food Standards Agency list. */
export type FoodBusiness = { id: string; name: string; postcode: string; rating: string }

export async function findFoodBusinesses(name: string, area: string): Promise<FoodBusiness[]> {
  const response = await fetch(`https://api.ratings.food.gov.uk/Establishments?${new URLSearchParams({ name, address: area, pageSize: '200' })}`, {
    headers: { 'x-api-version': '2', accept: 'application/json' }, signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`Food hygiene list answered ${response.status}`)
  const { establishments } = await response.json() as { establishments: Row[] }
  // Scotland writes "Awaiting Inspection", the rest of the UK "AwaitingInspection".
  return establishments.map(e => ({ id: String(e.FHRSID), name: e.BusinessName, postcode: (e.PostCode ?? '').trim(), rating: String(e.RatingValue).replace(/\s/g, '') }))
}

const plain = (name: string) => name.toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/^\s*the /, '').replace(/ (ltd|limited)\s*$/, '').trim()
/** Councils hide home addresses, so a home kitchen's entry has only the first half of its postcode. */
export function matching(list: FoodBusiness[], name: string, postcode: string) {
  const same = list.filter(b => plain(b.name) === plain(name))
  const exact = same.filter(b => b.postcode === postcode)
  return exact.length ? exact : same.filter(b => b.postcode === postcode.split(' ')[0])
}
const low = (rating: string | null) => ['0', '1', '2', 'ImprovementRequired'].includes(rating ?? '')
const fine = (rating: string) => ['3', '4', '5', 'Pass', 'PassandEatSafe', 'AwaitingInspection', 'AwaitingPublication'].includes(rating)

const kinds = ['hygiene', 'insurance'] as const
const refuseInTrial = (c: Context) => { if (c.trial) throw new ActionError('This is a trial. Do not send documents.') }
const uploaded = async (c: Context, kitchenId: string) => (await c.db.all('SELECT kind FROM documents WHERE kitchenId = ?', kitchenId)).map(d => d.kind as string)

action('save_kitchen_document', 'kitchen', false, "Upload a photo of the seller's food hygiene certificate or insurance. Only the seller and staff can use it. A new photo replaces the old one.",
  { kind: z.enum(kinds), photo }, async (input, c) => {
    refuseInTrial(c)
    const data = cleanJpeg(Buffer.from(input.photo, 'base64'))
    // shortcut: kept in the database, so it is private and backed up with everything else. Move to a private file store past a few thousand sellers.
    await c.db.run('INSERT INTO documents (kitchenId, kind, photo, addedAt) VALUES (?, ?, ?, ?) ON CONFLICT (kitchenId, kind) DO UPDATE SET photo = excluded.photo, addedAt = excluded.addedAt',
      (await myKitchen(c)).id, input.kind, data, c.now().getTime())
    return { saved: true }
  })

action('get_kitchen_document', 'admin', true, "Staff: a seller's uploaded certificate or insurance, as a base64 JPEG.",
  { kitchenId: id, kind: z.enum(kinds) }, async (input, c) => {
    const found = await c.db.get('SELECT photo, addedAt FROM documents WHERE kitchenId = ? AND kind = ?', input.kitchenId, input.kind)
    if (!found) throw new ActionError('That document was not uploaded.', 404)
    await insert(c.db, 'staffAudit', { staffId: c.user.id, kitchenId: input.kitchenId, event: 'view_' + input.kind, createdAt: c.now().getTime() })
    return { photo: (found.photo as Buffer).toString('base64'), addedAt: new Date(found.addedAt).toISOString() }
  })

action('submit_kitchen_documents', 'kitchen', false,
  'Send the kitchen for checking, after uploading both documents with save_kitchen_document. Staff review submissions and renewals. waitingFor lists any checks still needed.',
  { registeredName: z.string().trim().max(100).default('').describe('The name on the council food registration, if it is not the kitchen name'),
    registrationRef: text(100), hygieneCertificateRef: text(100), insuranceRef: text(100), documentsExpire: z.iso.date().describe('Earliest expiry date'),
    sellerIsResponsible: z.literal(true).describe('The seller confirms they are the food business, registered with their council, insured, and responsible for food safety and allergen accuracy') },
  async ({ sellerIsResponsible: _, ...documents }, c) => {
    refuseInTrial(c)
    const now = c.now().getTime()
    const kitchenId = await atomically(c, async c => {
      const k = await myKitchen(c, hold)
      if (k.status === 'suspended') throw new ActionError('This kitchen is suspended. Contact support.', 403)
      if (documents.documentsExpire <= londonTime(c.now()).day) throw new ActionError('These documents have expired.')
      if (documents.documentsExpire > londonTime(new Date(now + 400 * day)).day) throw new ActionError('Give the date the first document expires. Insurance usually lasts a year.')
      if ((await uploaded(c, k.id)).length < kinds.length) throw new ActionError('Add a photo of your hygiene certificate and of your insurance.')
      if (k.documentsExpire && documents.documentsExpire > k.documentsExpire && !await c.db.get('SELECT 1 FROM documents WHERE kitchenId = ? AND addedAt > ?', k.id, k.agreedAt ?? 0)) throw new ActionError('Add a photo of the new document for the new date.')
      if (!accepted(c, k).length) throw new ActionError('Set up online payments, or save a card and accept cash, before going live.')
      const notes = manualReview(c) ? [reviewNote] : []
      await update(c.db, 'kitchens', k.id, { ...documents, status: 'pending', agreedAt: now, checkAt: now, checkNotes: JSON.stringify(notes) })
      if (notes.length && k.status !== 'pending') await notifyStaff(c, k, notes)
      return k.id as string
    })
    await checkKitchen(c, kitchenId).catch(error => console.error(`Kitchen ${kitchenId} will be checked again:`, error))
    const k = await myKitchen(c)
    return { status: k.status as string, waitingFor: JSON.parse(k.checkNotes) as string[] }
  })

/** Checks a kitchen that is due. If the public list is down, it is tried again in 10 minutes. */
export async function checkKitchen(c: Context, kitchenId: string) {
  const now = c.now().getTime(), claim = now + 10 * 60_000
  // Two servers may see the same kitchen, and only one changes the row.
  if (!await c.db.run("UPDATE kitchens SET checkAt = ? WHERE id = ? AND checkAt <= ? AND status IN ('pending', 'live')", claim, kitchenId, now)) return
  const seen = (await c.db.get('SELECT * FROM kitchens WHERE id = ?', kitchenId))!
  const name = seen.registeredName || seen.name
  const found = matching(await c.findFoodBusinesses(name, seen.postcode.split(' ')[0]), name, seen.postcode)
  await atomically(c, async c => {
    const k = await c.db.get(`SELECT * FROM kitchens WHERE id = ? AND checkAt = ? AND status IN ('pending', 'live') ${hold}`, kitchenId, claim)
    if (!k) return // The seller or staff changed it meanwhile.
    const business = found.length === 1 ? found[0] : undefined
    // Two sellers may claim the same registration at the same moment.
    if (business) await c.db.get('SELECT pg_advisory_xact_lock(hashtext(?))', business.id)
    const taken = business && await c.db.get("SELECT 1 FROM kitchens WHERE foodId = ? AND id != ? AND status != 'draft'", business.id, k.id)
    const match = taken ? undefined : business
    const rating = match?.rating ?? null
    const listing = taken ? 'Another kitchen already uses this council registration.'
      : found.length > 1 ? 'More than one business has this name nearby.'
      : !match ? 'Not on the public food hygiene list under this name and postcode yet.'
      : low(rating) ? `The hygiene rating is ${ratingLabel(rating!)}. We need 3 or more.`
      : !fine(rating!) ? 'The public list has no usable hygiene rating.' : null
    const change: Row = { foodRating: rating, ...(match && { foodId: match.id }) }
    if (k.status === 'live') {
      // Staff may have accepted a low rating or a missing entry, so only news counts.
      const paused = low(rating) && rating !== k.acceptedRating
      const notes = paused || (listing && !match && k.foodId) ? [listing!] : []
      await update(c.db, 'kitchens', k.id, { ...change, ...(paused && { status: 'pending' }), checkNotes: JSON.stringify(notes), checkAt: now + 7 * day })
      if (paused) await notify(c, k.ownerId, 'Your kitchen is paused', `${listing} You can keep going with orders you already have.`, { kitchenId: k.id })
      if (notes.length && JSON.stringify(notes) !== k.checkNotes) await notifyStaff(c, k, notes)
      return
    }
    const notes = [
      manualReview(c) && reviewNote,
      k.reportHold && 'A buyer reported a serious problem. Our staff are looking into it.',
      listing,
      c.payments && !k.stripeReady && 'Stripe has not confirmed who you are, because online payments are not set up.',
      k.documentsExpire < londonTime(c.now()).day && 'Your documents have expired.',
      (await uploaded(c, k.id)).length < kinds.length && 'A document photo is missing.',
      !accepted(c, k).length && 'No payment method is ready.',
    ].filter(note => !!note)
    await update(c.db, 'kitchens', k.id, { ...change, checkNotes: JSON.stringify(notes), ...(notes.length ? { checkAt: now + day } : { status: 'live', checkAt: now + 7 * day }) })
    if (!notes.length) {
      await rewardInviter(c, k.id)
      await notify(c, k.ownerId, 'Your kitchen is live', `Hygiene: ${ratingLabel(rating!)}. Buyers can see this.`, { kitchenId: k.id })
    }
    // Staff already received an alert on submission. They can read updated findings in their queue.
    else if (!manualReview(c) && JSON.stringify(notes) !== k.checkNotes) await notifyStaff(c, k, notes as string[])
  })
}
/** Runs every minute on every server. */
export async function runChecks(c: Context) {
  for (const { id } of await c.db.all("SELECT id FROM kitchens WHERE checkAt <= ? AND status IN ('pending', 'live') ORDER BY checkAt LIMIT 20", c.now().getTime())) {
    await checkKitchen(c, id).catch(error => console.error(`Kitchen ${id} will be checked again:`, error))
  }
  await remindExpiring(c)
}
const remindExpiring = (c: Context) => atomically(c, async c => {
  const [today, week, month] = [0, 7, 30].map(days => londonTime(new Date(c.now().getTime() + days * day)).day)
  const stage = "documentsExpire || CASE WHEN documentsExpire < ? THEN ':0' WHEN documentsExpire <= ? THEN ':7' ELSE ':30' END"
  for (const k of await c.db.all(`UPDATE kitchens SET reminded = ${stage} WHERE status = 'live' AND documentsExpire <= ? AND reminded IS DISTINCT FROM ${stage} RETURNING id, ownerId, documentsExpire`,
    today, week, month, today, week)) {
    const expired = k.documentsExpire < today
    await notify(c, k.ownerId, expired ? 'Your documents have expired' : 'Your documents expire soon',
      expired ? 'Buyers cannot find your kitchen until you send new ones.' : `Send new ones before ${k.documentsExpire.split('-').reverse().join('/')}. Buyers cannot find your kitchen while our staff review them.`, { kitchenId: k.id })
  }
})
