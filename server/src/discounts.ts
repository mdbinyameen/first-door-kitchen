import { ActionError, londonTime, notify, type Context } from './actions.ts'
import type { Row } from './db.ts'

// The seller pays for every discount here. Each order gets one: whichever saves the buyer most.

export const offerKinds = ['percent', 'bogof', 'free_delivery'] as const
type Discount = { kind: typeof offerKinds[number]; percent: number | null }
export const offerLabel = (o: Discount) => o.kind === 'percent' ? `${o.percent}% off` : o.kind === 'bogof' ? 'Buy one, get one free' : 'Free delivery'

/** Orders that still count towards a limit. A cancelled or lapsed order gives its discount back. */
const counts = (c: Context) => `status NOT IN ('rejected', 'cancelled') AND (status != 'awaiting_payment' OR payBy > ${c.now().getTime()})`

/** Offers and voucher codes that have not ended. Codes are for the seller only. */
export const runningOffers = (c: Context, kitchenIds: string[]) => c.db.all(
  `SELECT f.*, GREATEST(0, f.orderLimit - (SELECT COUNT(*)::int FROM orders WHERE offerId = f.id AND ${counts(c)})) ordersLeft
   FROM offers f WHERE f.kitchenId = ANY(?) AND f.endedAt IS NULL AND f.lastDay >= ? ORDER BY f.createdAt`, kitchenIds, londonTime(c.now()).day)
/** What any buyer may see. */
export async function publicOffers(c: Context, kitchenIds: string[]) {
  const open = (await runningOffers(c, kitchenIds)).filter(o => !o.code && o.ordersLeft > 0)
  return (kitchenId: string) => open.filter(o => o.kitchenId === kitchenId).map(o => ({ label: offerLabel(o as Row & Discount), lastDay: o.lastDay as string }))
}

/** One stamp for each completed order. Using the reward spends a full card. */
export async function stampCard(c: Context, k: Row, buyerId?: string) {
  if (!k.stampsNeeded) return null
  const found = buyerId ? await c.db.get(`SELECT COUNT(*) FILTER (WHERE status = 'completed')::int earned, COALESCE(SUM(stampsSpent) FILTER (WHERE ${counts(c)}), 0)::int spent
    FROM orders WHERE buyerId = ? AND kitchenId = ? AND createdAt >= ?`, buyerId, k.id, k.stampsFrom) : null
  return { needed: k.stampsNeeded as number, percent: k.stampsPercent as number, stamps: found ? found.earned - found.spent as number : null }
}

/** What the buyer pays for the food itself. Commission is taken on this. */
export const foodPence = (o: Row) => o.subtotalPence - (o.discountKind === 'free_delivery' ? 0 : o.discountPence) as number

/** The smallest card payment Stripe takes. */
const smallestTotalPence = 30

export async function bestDiscount(c: Context, k: Row, order: { items: { quantity: number; pricePence: number }[]; subtotalPence: number; deliveryFeePence: number; readyNow: boolean; code?: string }) {
  const none = { discountPence: 0, discountKind: null, discountLabel: null, offerId: null, stampsSpent: 0 }
  if (order.readyNow) {
    if (order.code) throw new ActionError('Codes do not work on food that is ready now. Its price is already reduced.')
    return { ...none, codeNote: null }
  }
  const offers = await runningOffers(c, [k.id])
  const voucher = order.code && offers.find(o => o.code === order.code)
  if (order.code && (!voucher || !voucher.ordersLeft)) throw new ActionError('That code does not work here, or it has ended.')
  if (voucher && c.user && await c.db.get(`SELECT 1 FROM orders WHERE buyerId = ? AND offerId = ? AND ${counts(c)}`, c.user.id, voucher.id)) throw new ActionError('You have already used that code.')
  const card = await stampCard(c, k, c.user?.id)
  const choices = [
    ...offers.filter(o => !o.code && o.ordersLeft > 0).map(o => ({ kind: o.kind, percent: o.percent, offerId: o.id as string, before: '', stampsSpent: 0 })),
    ...(voucher ? [{ kind: voucher.kind, percent: voucher.percent, offerId: voucher.id as string, before: `Code ${voucher.code}: `, stampsSpent: 0 }] : []),
    // Last, so stamps are kept when another offer saves as much.
    ...(card?.stamps != null && card.stamps >= card.needed ? [{ kind: 'percent' as const, percent: card.percent, offerId: null, before: 'Stamp card: ', stampsSpent: card.needed }] : []),
  ]
  const most = Math.max(0, order.subtotalPence + order.deliveryFeePence - smallestTotalPence)
  let best: typeof none | { discountPence: number; discountKind: string; discountLabel: string; offerId: string | null; stampsSpent: number } = none
  for (const o of choices) {
    const saves = Math.min(most, o.kind === 'percent' ? Math.round(order.subtotalPence * o.percent / 100)
      : o.kind === 'bogof' ? order.items.reduce((sum, i) => sum + Math.floor(i.quantity / 2) * i.pricePence, 0) : order.deliveryFeePence)
    if (saves > best.discountPence) best = { discountPence: saves, discountKind: o.kind, discountLabel: o.before + offerLabel(o), offerId: o.offerId, stampsSpent: o.stampsSpent }
  }
  const codeNote = voucher && best.offerId !== voucher.id ? best.discountPence ? 'Another offer saves you as much or more, so your code was not used.' : 'This code saves nothing on this order.' : null
  return { ...best, codeNote }
}

export const inviteReward = 10
/** A short code that a seller can read out. */
export const inviteCode = (kitchenId: string) => kitchenId.slice(0, 8).toUpperCase()
/** The live kitchen behind a seller's invite code. */
export async function inviterFor(c: Context, code: string) {
  const found = await c.db.all("SELECT id FROM kitchens WHERE upper(left(id, 8)) = ? AND status = 'live'", code)
  if (found.length !== 1) throw new ActionError('That invite code was not found. Check it, or leave it empty.')
  return found[0].id as string
}
/** Call when a kitchen completes an order. The first one rewards the seller who invited them, once. An order placed by either seller does not count. */
export async function rewardInviter(c: Context, kitchenId: string, buyerId: string) {
  const joined = await c.db.get('UPDATE kitchens SET inviteRewarded = 1 WHERE id = ? AND invitedBy IS NOT NULL AND inviteRewarded = 0 AND NOT EXISTS (SELECT 1 FROM kitchens own WHERE own.ownerId = ? AND own.id IN (kitchens.id, kitchens.invitedBy)) RETURNING name, invitedBy', kitchenId, buyerId)
  if (!joined) return
  const inviter = (await c.db.get('UPDATE kitchens SET freeOrdersLeft = freeOrdersLeft + ? WHERE id = ? RETURNING ownerId', inviteReward, joined.invitedBy))!
  await notify(c, inviter.ownerId, `${joined.name} finished a first order`, `Thank you for inviting them. Your next ${inviteReward} orders are free of commission, on top of any you had left.`, { kitchenId: joined.invitedBy })
}
