import { action, ActionError, atomically, commissionFor, hold, insert, liveKitchen, londonTime, myKitchen, notify, orderPlaced, pounds, update, type Context } from './actions.ts'
import type { Row } from './db.ts'
import { CardDeclined, type PaymentEvent, type Payments } from './stripe.ts'

const minute = 60_000, day = 86400_000
/** Smaller amounts wait for the next month, so card fees do not eat them. */
const smallestInvoicePence = 500
const terms = 'First Door Kitchen will charge this card each month for commission on cash and in-person card orders. You see the amount in the app 3 days before each charge.'

function payments(c: Context): Payments {
  if (!c.payments) throw new ActionError('Payments are in test mode here, so there is nothing to set up.')
  return c.payments
}
const returnUrl = (c: Context) => `${c.baseUrl}/done`
const emailOf = async (c: Context, k: Row) => (await c.db.get('SELECT email FROM users WHERE id = ?', k.ownerId))!.email as string

/** Buyers can pay online as soon as Stripe has checked the seller. */
export async function refreshAccount(c: Context, k: Row) {
  if (!c.payments || !k.stripeAccountId) return
  const ready = await c.payments.canTakePayments(k.stripeAccountId)
  if (ready === !!k.stripeReady) return
  await update(c.db, 'kitchens', k.id, { stripeReady: Number(ready), ...(k.status === 'pending' && { checkAt: c.now().getTime() }) })
  await notify(c, k.ownerId, ready ? 'Online payments are on' : 'Online payments are paused',
    ready ? 'Buyers can now pay you online. The money goes to your Stripe account.' : 'Stripe needs something from you. Open online payments in My kitchen.', { kitchenId: k.id })
}

action('set_up_online_payments', 'kitchen', false, "Get a link where the seller connects their bank on Stripe's own page, so buyers can pay online. The seller must open it and fill it in themselves. Never ask for bank or identity details.", {},
  async (_, c) => {
    const k = await myKitchen(c)
    const account = k.stripeAccountId ?? await payments(c).openAccount(k.id, await emailOf(c, k), k.name)
    if (!k.stripeAccountId) await update(c.db, 'kitchens', k.id, { stripeAccountId: account })
    return { url: await payments(c).onboardingPage(account, returnUrl(c)) }
  })

async function customer(c: Context, k: Row) {
  if (k.stripeCustomerId) return k.stripeCustomerId as string
  const stripeCustomerId = await payments(c).openCustomer(k.id, await emailOf(c, k), k.name)
  await update(c.db, 'kitchens', k.id, { stripeCustomerId })
  return stripeCustomerId
}

action('save_commission_card', 'kitchen', false, "Get a link where the seller saves a card on Stripe's own page. Commission on cash and in-person card orders is charged to it each month. Needed before taking cash or card in person. Never ask for card details.", {},
  async (_, c) => {
    const k = await myKitchen(c)
    return { url: await payments(c).saveCardPage({ customer: await customer(c, k), kitchenId: k.id, terms, returnUrl: returnUrl(c) }) }
  })

action('pay_commission', 'kitchen', false, 'Get a link where the seller can pay the commission they owe now, instead of waiting for the monthly charge.', {},
  async (_, c) => {
    const k = await myKitchen(c)
    if (k.owedPence < 30) throw new ActionError(k.owedPence > 0 ? 'Card payments start at £0.30. This will be added to a later invoice.' : 'You owe nothing.')
    return { url: await payments(c).commissionPage({ customer: await customer(c, k), kitchenId: k.id, pence: k.owedPence, returnUrl: returnUrl(c) }) }
  })

action('get_commission', 'kitchen', true, 'What the seller owes First Door Kitchen, with each order and payment behind it. get_my_kitchen has the monthly invoices.', {}, async (_, c) => {
  const k = await myKitchen(c)
  return {
    owedPence: k.owedPence,
    entries: await c.db.all('SELECT kind, pence, orderId, createdAt FROM ledger WHERE kitchenId = ? ORDER BY seq DESC LIMIT 200', k.id),
  }
})

/** Not an action: only the payment page may call this. Returns Stripe's page for the order. */
export async function startPayment(c: Context, payToken: string) {
  const now = c.now().getTime(), expiresAt = now + 31 * minute // Stripe's shortest is 30
  const start = await atomically(c, async c => {
    const found = await c.db.get('SELECT kitchenId FROM orders WHERE payToken = ?', payToken)
    if (!found) throw new ActionError('Payment link not found.', 404)
    const k = await liveKitchen(c, found.kitchenId, hold)
    const order = (await c.db.get(`SELECT * FROM orders WHERE payToken = ? ${hold}`, payToken))!
    if (order.status !== 'awaiting_payment' || order.payBy <= now) throw new ActionError('This payment link has expired. Place the order again.', 410)
    if (order.checkoutUrl) return { url: order.checkoutUrl as string }
    // One page per order, so a buyer who taps twice cannot pay twice.
    if (order.checkoutAt > now - minute / 2) throw new ActionError('The payment page is opening. Try again in a few seconds.', 409)
    if (!k.stripeReady) throw new ActionError(`${k.name} can't take online payments right now.`)
    const commissionPence = await commissionFor(c, k, order)
    // The food stays reserved until Stripe's page has closed and its message has had time to arrive.
    await update(c.db, 'orders', order.id, { commissionPence, checkoutAt: now, payBy: expiresAt + 10 * minute })
    return { k, order, commissionPence }
  })
  if ('url' in start) return start.url!
  const { k, order, commissionPence } = start
  try {
    const page = await payments(c).orderPage({
      account: k.stripeAccountId, orderId: order.id, title: `Order from ${k.name}`, totalPence: order.totalPence, commissionPence, expiresAt, returnUrl: `${c.baseUrl}/pay/${payToken}`,
    })
    await update(c.db, 'orders', order.id, { checkoutId: page.id, checkoutUrl: page.url })
    return page.url
  } catch (error) {
    console.error(`Payment page for order ${order.id} did not open:`, error)
    await update(c.db, 'orders', order.id, { checkoutAt: 0 })
    throw new ActionError('The payment page is unavailable. Try again.', 503)
  }
}

/** Stripe may send an event twice or late, so each case checks what has already happened. */
export async function paymentEvent(c: Context, event: PaymentEvent) {
  if (event.kind === 'commissionPaid') return settle(c, event.kitchenId, event.pence, event.paymentId)
  if (event.kind === 'cardSaved') {
    // A failed invoice is tried again on the new card.
    return atomically(c, async c => {
      await update(c.db, 'kitchens', event.kitchenId, { cardId: event.cardId })
      await c.db.run("UPDATE invoices SET tryAt = ? WHERE kitchenId = ? AND status = 'open' AND tries > 0", c.now().getTime(), event.kitchenId)
    })
  }
  await atomically(c, async c => {
    const order = await c.db.get(`SELECT o.*, k.ownerId, k.status kitchenStatus, k.stripeAccountId FROM orders o JOIN kitchens k ON k.id = o.kitchenId WHERE o.id = ? ${hold} OF o`, event.orderId)
    // Sellers control their own Stripe account, so only the page we opened there counts.
    if (!order || order.stripeAccountId !== event.account || order.checkoutId !== event.checkoutId) return console.error(`Ignored a payment that is not ours: ${event.paymentId}`)
    if (order.paymentId) return
    await update(c.db, 'orders', order.id, { paymentId: event.paymentId })
    // Stripe's page can stay open after ready-now food can no longer be collected.
    const inTime = order.payBy > c.now().getTime() && Date.parse(order.dueAt) > c.now().getTime()
    if (order.status === 'awaiting_payment' && inTime && order.kitchenStatus === 'live') return orderPlaced(c, order, order.ownerId)
    await update(c.db, 'orders', order.id, { status: 'cancelled', payment: 'refunded', refundAt: c.now().getTime() })
    await notify(c, order.buyerId, 'Order not placed', 'Your payment arrived after the order had closed. You will be refunded.', { orderId: order.id })
  })
}

/** Records a commission payment once, however many times we hear about it. Paying early leaves a credit, never a second charge. */
const settle = (c: Context, kitchenId: string, pence: number, paymentId: string) => atomically(c, async c => {
  const k = await c.db.get(`SELECT * FROM kitchens WHERE id = ? ${hold}`, kitchenId)
  if (!k) return
  const added = await c.db.run("INSERT INTO ledger (kitchenId, kind, pence, paymentId, createdAt) VALUES (?, 'payment', ?, ?, ?) ON CONFLICT DO NOTHING", k.id, -pence, paymentId, c.now().getTime())
  if (!added) return
  await update(c.db, 'kitchens', k.id, { owedPence: k.owedPence - pence, overdue: 0 })
  await c.db.run("UPDATE invoices SET status = 'paid' WHERE kitchenId = ? AND status != 'paid'", k.id)
  await notify(c, k.ownerId, 'Commission paid', `Thank you. We received ${pounds(pence)}.`, { kitchenId: k.id })
})

const monthStart = (month: string) => {
  const start = Date.parse(`${month}-01T00:00:00Z`)
  return londonTime(new Date(start)).time === '00:00' ? start : start - 60 * minute
}

async function sendInvoices(c: Context) {
  const now = c.now().getTime(), month = londonTime(c.now()).day.slice(0, 7)
  for (const { id } of await c.db.all('SELECT id FROM kitchens k WHERE owedPence >= ? AND NOT EXISTS (SELECT 1 FROM invoices WHERE kitchenId = k.id AND month = ?)', smallestInvoicePence, month)) {
    await atomically(c, async c => {
      const k = (await c.db.get(`SELECT * FROM kitchens WHERE id = ? ${hold}`, id))!
      // Only what was owed when the month began. This month's orders go on the next invoice.
      const { recent } = (await c.db.get("SELECT COALESCE(SUM(pence), 0) recent FROM ledger WHERE kitchenId = ? AND kind = 'commission' AND createdAt >= ?", id, monthStart(month)))!
      const pence = k.owedPence - recent
      if (pence < smallestInvoicePence) return
      // An older unpaid invoice is part of this amount, so it is replaced.
      await c.db.run("UPDATE invoices SET status = 'replaced' WHERE kitchenId = ? AND status = 'open'", id)
      const added = await c.db.run('INSERT INTO invoices (kitchenId, month, pence, chargeAt, tryAt) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', id, month, pence, now + 3 * day, now + 3 * day)
      if (added) await notify(c, k.ownerId, 'Your commission invoice', `${pounds(pence)} for cash and in-person card orders. We will charge your card on ${londonTime(new Date(now + 3 * day)).day}.`, { kitchenId: id })
    })
  }
}

async function chargeInvoices(c: Context) {
  const now = c.now().getTime()
  for (const i of await c.db.all(`SELECT i.*, k.owedPence, k.cardId, k.stripeCustomerId, k.ownerId FROM invoices i JOIN kitchens k ON k.id = i.kitchenId WHERE i.status = 'open' AND i.tryAt <= ?`, now)) {
    const pence = Math.min(i.pence, i.owedPence)
    try {
      if (pence < 30) { await c.db.run("UPDATE invoices SET status = 'paid' WHERE kitchenId = ? AND month = ?", i.kitchenId, i.month); continue }
      if (!i.cardId) throw new CardDeclined('No card is saved')
      const paymentId = await payments(c).chargeCard({ customer: i.stripeCustomerId, cardId: i.cardId, kitchenId: i.kitchenId, pence, key: `invoice-${i.kitchenId}-${i.month}-${i.tries}-${pence}` })
      await settle(c, i.kitchenId, pence, paymentId)
    } catch (error) {
      // Anything but a refused card is our problem or Stripe's: the same charge is tried again next time.
      if (!(error instanceof CardDeclined)) { console.error(`Invoice ${i.month} for ${i.kitchenId} was not charged:`, error); continue }
      const overdue = now >= i.chargeAt + 7 * day
      await atomically(c, async c => {
        const counted = await c.db.run("UPDATE invoices SET tries = tries + 1, tryAt = ? WHERE kitchenId = ? AND month = ? AND status = 'open' AND tries = ?", overdue ? null : now + 2 * day, i.kitchenId, i.month, i.tries)
        if (!counted) return
        if (overdue) await update(c.db, 'kitchens', i.kitchenId, { overdue: 1 })
        await notify(c, i.ownerId, overdue ? 'Cash and card orders are paused' : 'Your card was not charged',
          overdue ? `${pounds(pence)} commission is overdue. Pay it in My kitchen to take cash again.` : `We could not take ${pounds(pence)} commission. Pay it or save a new card in My kitchen. We will try again in 2 days.`, { kitchenId: i.kitchenId })
      })
    }
  }
}

async function sendRefunds(c: Context) {
  const now = c.now().getTime()
  for (const o of await c.db.all('SELECT o.*, k.stripeAccountId FROM orders o JOIN kitchens k ON k.id = o.kitchenId WHERE refundAt <= ? LIMIT 100', now)) {
    try {
      await payments(c).refund({ account: o.stripeAccountId, orderId: o.id, paymentId: o.paymentId, commissionPence: o.commissionPence })
      await update(c.db, 'orders', o.id, { refundAt: null, refundProblem: null })
    } catch (error) {
      // Staff see this in list_kitchens_for_review.
      console.error(`Refund for order ${o.id} failed:`, error)
      await update(c.db, 'orders', o.id, { refundAt: now + 60 * minute, refundProblem: String((error as Error).message).slice(0, 300) })
    }
  }
}

/** Runs every minute on every server. Each step is safe to run twice at once. */
export async function runBilling(c: Context) {
  const jobs = [sendRefunds, sendInvoices, chargeInvoices, async (c: Context) => {
    for (const k of await c.db.all(`UPDATE kitchens SET stripeCheckedAt = ? WHERE stripeAccountId IS NOT NULL AND stripeCheckedAt < ? RETURNING *`, c.now().getTime(), c.now().getTime() - 60 * minute)) await refreshAccount(c, k)
  }, async (c: Context) => {
    // A closed account's card must not stay at Stripe.
    for (const k of await c.db.all("SELECT k.* FROM kitchens k JOIN users u ON u.id = k.ownerId WHERE k.stripeCustomerId IS NOT NULL AND u.email = 'deleted-' || u.id")) {
      await payments(c).forgetCustomer(k.stripeCustomerId); await update(c.db, 'kitchens', k.id, { stripeCustomerId: null, cardId: null })
    }
  }]
  for (const job of jobs) await job(c).catch(error => console.error('Billing step failed:', error))
}
