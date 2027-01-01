import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type IncomingMessage } from 'node:http'
import { type AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import Stripe from 'stripe'
import sharp from 'sharp'
import { allergenNames } from '../src/actions.ts'
import { createApp } from '../src/app.ts'
import { runBilling } from '../src/billing.ts'
import { openDb } from '../src/db.ts'
import { CardDeclined, stripePayments, type PaymentEvent, type Payments } from '../src/stripe.ts'

const day = 86400_000
let clock = new Date('2027-01-04T10:00:00Z')
const admin = await openDb()
const name = `nearmade_billing_${process.pid}`
await admin.run(`CREATE DATABASE ${name}`)
const testUrl = new URL(process.env.DATABASE_URL ?? 'postgres://fdk:fdk@localhost:5433/fdk'); testUrl.pathname = `/${name}`
const db = await openDb(testUrl.href)

// Stands in for Stripe. `calls` is what it was asked to do.
const calls: Record<string, any[]> = { orderPage: [], refund: [], chargeCard: [], forgetCustomer: [] }
let active = false, refuseCard = false, stripeDown = false, pages = 0
const up = <T>(value: T) => { if (stripeDown) throw new Error('Stripe is down'); return value }
const fake: Payments = {
  openAccount: async id => `acct_${id}`, onboardingPage: async account => `https://stripe.test/${account}`, canTakePayments: async () => up(active),
  orderPage: async o => { up(0); calls.orderPage.push(o); return { id: `cs_${++pages}`, url: `https://stripe.test/pay/${pages}` } },
  refund: async o => { up(0); calls.refund.push(o) },
  openCustomer: async id => `cus_${id}`, forgetCustomer: async id => { calls.forgetCustomer.push(id) },
  saveCardPage: async () => 'https://stripe.test/card', commissionPage: async o => `https://stripe.test/owed/${o.pence}`,
  chargeCard: async o => { up(0); if (refuseCard) throw new CardDeclined('declined'); calls.chargeCard.push(o); return `pi_${o.key}` },
  readEvent: async body => JSON.parse(body.toString()) as PaymentEvent,
}
let base = '', server: ReturnType<typeof createApp>, seller = '', buyer = '', staff = '', kitchenId = '', dishId = ''
const post = async (path: string, body: unknown, token?: string) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json() as any }
}
const ok = async (action: string, input: unknown, token?: string) => { const r = await post(`/api/${action}`, input, token); assert.equal(r.status, 200, `${action}: ${r.body.error}`); return r.body }
const photo = (await sharp({ create: { width: 20, height: 20, channels: 3, background: 'white' } }).jpeg().toBuffer()).toString('base64')
const fails = async (action: string, input: unknown, token: string, pattern: RegExp) => { const r = await post(`/api/${action}`, input, token); assert.notEqual(r.status, 200); assert.match(r.body.error, pattern) }
const event = async (e: PaymentEvent) => assert.equal((await post('/stripe/webhook', e)).status, 200)
const openPage = (order: any) => fetch(order.paymentUrl, { method: 'POST', redirect: 'manual' })
let placed = 0
const place = (payWith = 'online') => {
  // The next Friday at least two days ahead, so every order has notice and its own portions.
  let due = clock.getTime() + 2 * day; while (new Date(due).getUTCDay() !== 5) due += day
  return ok('place_order', { kitchenId, items: [{ dishId, quantity: 1 }], fulfilment: 'pickup', dueAt: `${new Date(due).toISOString().slice(0, 10)}T14:00:00Z`, payWith, note: `Order ${++placed}` }, buyer)
}
const paid = async (order: any, change = {}) => {
  const { checkoutId } = (await db.get('SELECT checkoutId FROM orders WHERE id = ?', order.id))!
  const e = { kind: 'orderPaid' as const, account: `acct_${kitchenId}`, orderId: order.id, checkoutId, paymentId: `pi_${order.id}`, ...change }
  await event(e); return e
}
const mine = () => ok('get_my_kitchen', {}, seller)
const get = (order: any) => ok('get_order', { orderId: order.id }, buyer)
const finish = async (order: any) => {
  await ok('respond_to_order', { orderId: order.id, accept: true }, seller)
  for (const status of ['cooking', 'ready']) await ok('update_order_status', { orderId: order.id, status }, seller)
  await ok('update_order_status', { orderId: order.id, status: 'completed', pin: (await get(order)).pin }, seller)
}
const owe = (owedPence: number) => db.run('UPDATE kitchens SET owedPence = ?, freeOrdersLeft = 0 WHERE id = ?', owedPence, kitchenId)
const bill = () => runBilling(server.context())
const invoices = () => mine().then(k => k.invoices)

before(async () => {
  const probe = createServer().listen(0, '127.0.0.1'); await once(probe, 'listening')
  const { port } = probe.address() as AddressInfo; probe.close(); await once(probe, 'close')
  base = `http://127.0.0.1:${port}`
  server = createApp({ db, baseUrl: base, now: () => clock, findPostcode: async () => ({ lat: 51.58, lng: -0.02 }), findFoodBusinesses: async () => [], payments: fake })
  server.listen(port, '127.0.0.1'); await once(server, 'listening')
  const account = async (n: string) => (await post('/auth/sign-up', { email: `${n}@example.com`, password: 'long-enough-1', name: n })).body.token as string
  seller = await account('seller'); buyer = await account('buyer'); await account('staff')
  await db.run("UPDATE users SET isAdmin = 1 WHERE email = 'staff@example.com'")
  staff = (await post('/auth/sign-in', { email: 'staff@example.com', password: 'long-enough-1' })).body.token
  kitchenId = (await ok('save_kitchen', { name: 'K', about: 'a', cuisine: 'c', address: '1 Road', postcode: 'E17 7JN', openDays: [5], openFrom: '11:00', openTo: '20:00', noticeHours: 1, offersDelivery: false, accepts: ['online', 'cash'] }, seller)).id
  dishId = (await ok('save_dish', { name: 'Curry', description: 'd', pricePence: 1500, ingredients: 'i', allergens: Object.fromEntries(allergenNames.map(a => [a, a === 'milk' ? 'contains' : 'does_not_contain'])), portionsPerDay: 50 }, seller)).id
})
after(async () => { server.close(); server.closeAllConnections(); await db.close(); await admin.run(`DROP DATABASE ${name}`); await admin.close() })

test('a kitchen cannot go live until it can be paid, and cash needs a saved card', async () => {
  const documents = { registrationRef: 'r', hygieneCertificateRef: 'h', insuranceRef: 'i', documentsExpire: new Date(clock.getTime() + 300 * day).toISOString().slice(0, 10), sellerIsResponsible: true }
  for (const kind of ['hygiene', 'insurance']) await ok('save_kitchen_document', { kind, photo }, seller)
  await fails('submit_kitchen_documents', documents, seller, /Set up online payments/)
  assert.equal((await ok('set_up_online_payments', {}, seller)).url, `https://stripe.test/acct_${kitchenId}`)
  await bill(); assert.equal((await mine()).onlinePaymentsReady, false)
  active = true; clock = new Date(clock.getTime() + 2 * 3600_000)
  await bill(); assert.equal((await mine()).onlinePaymentsReady, true)
  await ok('submit_kitchen_documents', documents, seller)
  await ok('review_kitchen', { kitchenId, decision: 'approve', message: 'ok' }, staff)
  assert.deepEqual((await ok('get_kitchen', { kitchenId })).accepts, ['online'])
  await ok('save_commission_card', {}, seller)
  await event({ kind: 'cardSaved', kitchenId, cardId: 'pm_1' })
  assert.deepEqual((await ok('get_kitchen', { kitchenId })).accepts, ['online', 'cash'])
})

test('updates show the current status of each order, not old messages', async () => {
  const updates = async (token: string) => (await ok('get_updates', {}, token)).updates.map((u: any) => [u.state, u.title, u.label])
  assert.deepEqual((await updates(seller)).filter((u: any) => u[0] === 'todo'), [['todo', '1 dish without a photo', 'Add']])
  const order = await place('cash')
  assert.deepEqual(await updates(buyer), [['todo', '1 × Curry', 'Confirm']])
  assert.equal((await updates(seller)).some((u: any) => u[1] === '1 × Curry'), false)
  await openPage(order)
  assert.deepEqual((await updates(seller)).find((u: any) => u[1] === '1 × Curry'), ['todo', '1 × Curry', 'Answer by Mon 18:00'])
  assert.deepEqual(await updates(buyer), [['doing', '1 × Curry', 'Waiting for the kitchen']])
  await ok('respond_to_order', { orderId: order.id, accept: false }, seller)
  assert.deepEqual((await updates(seller)).filter((u: any) => u[1] === '1 × Curry'), [['stopped', '1 × Curry', 'Declined']])
})

test('only a real payment for our own page places an online order, once', async () => {
  const order = await place()
  stripeDown = true; assert.equal((await openPage(order)).status, 409); stripeDown = false
  const [a, b] = [await openPage(order), await openPage(order)]
  assert.equal(a.status, 303); assert.equal(a.headers.get('location'), b.headers.get('location'))
  assert.equal(calls.orderPage.length, 1); assert.equal(calls.orderPage[0].commissionPence, 0)
  assert.equal((await get(order)).status, 'awaiting_payment')
  await paid(order, { checkoutId: 'cs_sellers_own' }); await paid(order, { account: 'acct_other' })
  assert.equal((await get(order)).status, 'awaiting_payment')
  await paid(order); await paid(order)
  assert.deepEqual([(await get(order)).status, (await get(order)).payment], ['placed', 'paid'])
  const { count } = (await db.get("SELECT COUNT(*) count FROM notifications WHERE orderId = ? AND title = 'New order'", order.id))!
  assert.equal(count, 1)
  await finish(order); assert.equal((await mine()).freeOrdersLeft, 49)
})

test('a free order is promised to one buyer only, and later orders carry 10%', async () => {
  await db.run('UPDATE kitchens SET freeOrdersLeft = 1 WHERE id = ?', kitchenId)
  const [first, next] = [await place(), await place()]
  await openPage(first); await openPage(next)
  assert.deepEqual(calls.orderPage.slice(-2).map(o => o.commissionPence), [0, 150])
  await paid(first); await paid(next); await finish(next); await finish(first)
  assert.deepEqual([(await mine()).freeOrdersLeft, (await mine()).owedPence], [0, 0])
})

test('refunds are sent once, and tried again when Stripe is down', async () => {
  const order = await place(); await openPage(order); await paid(order)
  await ok('respond_to_order', { orderId: order.id, accept: false }, seller)
  assert.equal((await get(order)).payment, 'refunded')
  stripeDown = true; await bill(); assert.equal(calls.refund.length, 0)
  assert.equal((await ok('list_kitchens_for_review', {}, staff)).failedRefunds[0].orderId, order.id)
  stripeDown = false; clock = new Date(clock.getTime() + 2 * 3600_000); await bill(); await bill()
  assert.deepEqual(calls.refund, [{ account: `acct_${kitchenId}`, orderId: order.id, paymentId: `pi_${order.id}`, commissionPence: 150 }])
  assert.equal((await ok('list_kitchens_for_review', {}, staff)).failedRefunds.length, 0)
})

test('paying for an order that was cancelled or has closed is refunded, not cooked', async () => {
  const cancelled = await place(); await openPage(cancelled); await ok('cancel_order', { orderId: cancelled.id }, buyer); await paid(cancelled)
  const late = await place(); await openPage(late); clock = new Date(clock.getTime() + 3600_000); await paid(late)
  await bill()
  assert.deepEqual(calls.refund.slice(-2).map(r => r.orderId).sort(), [cancelled.id, late.id].sort())
  assert.equal((await get(late)).status, 'cancelled')
})

test('a payment that arrives after a surprise bag can be collected is refunded', async () => {
  const before = clock
  try {
    clock = new Date(`${clock.toISOString().slice(0, 10)}T12:00:00Z`)
    const bag = await ok('offer_bag', { dishIds: [dishId], count: 1, pricePence: 300, usualPence: 900, from: '12:00', until: '12:40', safeToEat: true }, seller)
    clock = new Date(clock.getTime() + 20 * 60_000)
    const late = await ok('place_order', { kitchenId, items: [{ dishId: bag.id, quantity: 1 }], fulfilment: 'pickup', dueAt: clock.toISOString() }, buyer)
    await openPage(late)
    clock = new Date(clock.getTime() + 25 * 60_000)
    await paid(late)
    assert.deepEqual([(await get(late)).status, (await get(late)).payment], ['cancelled', 'refunded'])
  } finally { clock = before }
})

test('cash commission is invoiced on the 1st, charged 3 days later, and only for the past month', async () => {
  await owe(0)
  const cash = async () => { const o = await place('cash'); await openPage(o); await finish(o) }
  for (let i = 0; i < 4; i++) await cash()
  assert.equal((await mine()).owedPence, 600)
  assert.deepEqual((await ok('get_commission', {}, seller)).entries.map((e: any) => e.pence), [150, 150, 150, 150])
  await bill(); assert.equal((await invoices()).length, 0)
  clock = new Date('2027-02-01T09:00:00Z'); await cash()
  await bill(); await bill()
  assert.deepEqual((await invoices()).map((i: any) => [i.month, i.pence, i.status]), [['2027-02', 600, 'open']])
  assert.equal(calls.chargeCard.length, 0)
  clock = new Date(clock.getTime() + 3 * day)
  await Promise.all([bill(), bill()]); await bill()
  assert.equal(new Set(calls.chargeCard.map(o => o.key)).size, 1)
  assert.deepEqual([calls.chargeCard[0].pence, (await mine()).owedPence, (await invoices())[0].status], [600, 150, 'paid'])
})

test('under £5 waits for the next month', async () => {
  await owe(499); clock = new Date('2027-03-01T09:00:00Z'); await bill()
  assert.equal((await invoices()).length, 1)
})

test('a refused card is tried again, then cash stops until the seller pays', async () => {
  await owe(3000); clock = new Date('2027-04-01T09:00:00Z'); await bill()
  refuseCard = true
  const start = clock.getTime(), accepts = async () => (await ok('get_kitchen', { kitchenId })).accepts
  clock = new Date(start + 3 * day); await bill(); await bill()
  assert.equal((await db.get("SELECT tries FROM invoices WHERE month = '2027-04'"))!.tries, 1)
  assert.deepEqual(await accepts(), ['online', 'cash'])
  for (const d of [5, 7, 9, 11]) { clock = new Date(start + d * day); await bill() }
  assert.deepEqual(await accepts(), ['online']); assert.equal((await mine()).commissionOverdue, true)
  clock = new Date(start + 20 * day); await bill()
  assert.equal((await db.get("SELECT tries FROM invoices WHERE month = '2027-04'"))!.tries, 5)
  // Stripe tells us twice. It counts once.
  assert.equal((await ok('pay_commission', {}, seller)).url, 'https://stripe.test/owed/3000')
  for (let i = 0; i < 2; i++) await event({ kind: 'commissionPaid', kitchenId, pence: 3000, paymentId: 'pi_now' })
  assert.deepEqual(await accepts(), ['online', 'cash'])
  assert.deepEqual([(await mine()).owedPence, (await invoices())[0].status], [0, 'paid'])
})

test('a new card settles a failed invoice at once, and a Stripe outage is never counted as a refusal', async () => {
  await owe(3000); clock = new Date('2027-05-01T09:00:00Z'); await bill()
  clock = new Date(clock.getTime() + 3 * day)
  stripeDown = true; refuseCard = false; await bill()
  assert.equal((await db.get("SELECT tries FROM invoices WHERE month = '2027-05'"))!.tries, 0)
  stripeDown = false; refuseCard = true; await bill()
  refuseCard = false; await event({ kind: 'cardSaved', kitchenId, cardId: 'pm_2' }); await bill()
  assert.equal(calls.chargeCard.at(-1).cardId, 'pm_2'); assert.equal((await mine()).owedPence, 0)
})

test("a closed account's card is removed from Stripe", async () => {
  await post('/auth/delete-account', { email: 'seller@example.com', password: 'long-enough-1' })
  await bill(); await bill()
  assert.deepEqual(calls.forgetCustomer, [`cus_${kitchenId}`])
})

test('the real Stripe library sends what we mean, and refuses forged events', async () => {
  const seen: { path: string; headers: IncomingMessage['headers']; body: any }[] = []
  let answer: any = {}, status = 200
  const stub = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk
    seen.push({ path: `${req.method} ${req.url}`, headers: req.headers, body: raw.startsWith('{') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw)) })
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
  }).listen(0, '127.0.0.1'); await once(stub, 'listening')
  const secrets = ['whsec_ours', 'whsec_sellers']
  const real = stripePayments('sk_test_x', secrets, { host: '127.0.0.1', port: (stub.address() as AddressInfo).port, protocol: 'http', maxNetworkRetries: 0 })
  try {
    answer = { id: 'acct_1' }; assert.equal(await real.openAccount('k', 'a@example.com', 'K'), 'acct_1')
    assert.deepEqual(seen.at(-1)!.body.defaults.responsibilities, { fees_collector: 'stripe', losses_collector: 'stripe' })
    answer = { configuration: { merchant: { capabilities: { card_payments: { status: 'pending' } } } } }; assert.equal(await real.canTakePayments('acct_1'), false)
    answer.configuration.merchant.capabilities.card_payments.status = 'active'; assert.equal(await real.canTakePayments('acct_1'), true)
    answer = { id: 'cs_1', url: 'https://x' }
    const page = { account: 'acct_1', orderId: 'o', title: 'T', totalPence: 1500, commissionPence: 150, expiresAt: 1_800_000_000_000, returnUrl: 'https://r' }
    await real.orderPage(page)
    assert.equal(seen.at(-1)!.headers['stripe-account'], 'acct_1')
    assert.equal(seen.at(-1)!.body['payment_intent_data[application_fee_amount]'], '150')
    assert.equal(seen.at(-1)!.body['allowed_payment_method_types[0]'], 'card')
    await real.orderPage({ ...page, commissionPence: 0 }); assert.equal('payment_intent_data[application_fee_amount]' in seen.at(-1)!.body, false)
    await real.refund({ account: 'acct_1', orderId: 'o', paymentId: 'pi', commissionPence: 150 })
    assert.deepEqual([seen.at(-1)!.body.refund_application_fee, seen.at(-1)!.headers['idempotency-key'], seen.at(-1)!.headers['stripe-account']], ['true', 'refund-o', 'acct_1'])
    const charge = { customer: 'cus', cardId: 'pm', kitchenId: 'k', pence: 3000, key: 'invoice-1' }
    answer = { id: 'pi_1', status: 'succeeded' }; assert.equal(await real.chargeCard(charge), 'pi_1')
    assert.deepEqual([seen.at(-1)!.body.off_session, seen.at(-1)!.body.confirm, seen.at(-1)!.headers['idempotency-key'], seen.at(-1)!.headers['stripe-account']], ['true', 'true', 'invoice-1', undefined])
    status = 402; answer = { error: { type: 'card_error', code: 'authentication_required', message: 'no' } }; await assert.rejects(real.chargeCard(charge), CardDeclined)
    status = 500; answer = { error: { type: 'api_error', message: 'no' } }; await assert.rejects(real.chargeCard(charge), e => !(e instanceof CardDeclined))
    status = 400; answer = { error: { type: 'invalid_request_error', code: 'charge_already_refunded', message: 'no' } }; await real.refund({ account: 'acct_1', orderId: 'o', paymentId: 'pi', commissionPence: 0 })

    const signer = new Stripe('sk_test_x')
    const sign = (e: object, secret: string) => { const payload = JSON.stringify({ object: 'event', ...e }); return real.readEvent(Buffer.from(payload), signer.webhooks.generateTestHeaderString({ payload, secret })) }
    const session = { type: 'checkout.session.completed', account: 'acct_1', data: { object: { id: 'cs_1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_9', metadata: { orderId: 'o' } } } }
    assert.deepEqual(await sign(session, secrets[1]), { kind: 'orderPaid', account: 'acct_1', orderId: 'o', checkoutId: 'cs_1', paymentId: 'pi_9' })
    await assert.rejects(sign(session, 'whsec_forged'), /signature/)
    const commission = { type: 'payment_intent.succeeded', data: { object: { id: 'pi_2', amount_received: 3000, metadata: { commissionFrom: 'k' } } } }
    assert.deepEqual(await sign(commission, secrets[0]), { kind: 'commissionPaid', kitchenId: 'k', pence: 3000, paymentId: 'pi_2' })
    // A seller could make this on their own account to clear their debt.
    assert.equal(await sign({ ...commission, account: 'acct_1' }, secrets[1]), undefined)
  } finally { stub.close(); stub.closeAllConnections() }
})
