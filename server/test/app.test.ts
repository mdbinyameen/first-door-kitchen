import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { allergenNames } from '../src/actions.ts'
import { createApp } from '../src/app.ts'
import { openDb } from '../src/db.ts'

let clock = new Date('2027-01-04T10:00:00Z') // a Monday
const db = openDb(':memory:')
const places: Record<string, { lat: number; lng: number }> = { 'E17 7JN': { lat: 51.58431, lng: -0.02162 }, 'E17 9QT': { lat: 51.5902, lng: -0.0101 }, 'M1 1AE': { lat: 53.4774, lng: -2.2309 } }
let base = ''
let server: ReturnType<typeof createApp>

const post = async (path: string, body: unknown, token?: string) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json() as any }
}
const ok = async (action: string, input: unknown, token?: string) => {
  const r = await post(`/api/${action}`, input, token)
  assert.equal(r.status, 200, `${action}: ${r.body.error}`)
  return r.body
}
const fails = async (action: string, input: unknown, token: string | undefined, pattern: RegExp) => {
  const r = await post(`/api/${action}`, input, token)
  assert.notEqual(r.status, 200, `${action} should fail`)
  assert.match(r.body.error, pattern)
}
const account = async (name: string) => (await post('/auth/sign-up', { email: `${name}@example.com`, password: 'long-enough-1', name })).body.token as string
const pay = (order: any) => fetch(order.paymentUrl, { method: 'POST' })

const kitchen = { name: 'Test Kitchen', about: 'Home food', cuisine: 'Thai', address: '7 Secret Road', postcode: 'E17 7JN', openDays: [5, 6], openFrom: '11:00', openTo: '20:00', noticeHours: 24, offersDelivery: true, deliveryRadiusKm: 4, deliveryFeePence: 200, minimumOrderPence: 0 }
const answers = (changes = {}) => ({ ...Object.fromEntries(allergenNames.map(a => [a, 'does_not_contain'])), ...changes })
const dish = { name: 'Green curry', description: 'Spicy', pricePence: 800, ingredients: 'Coconut, fish sauce', allergens: answers({ fish: 'contains' }), portionsPerDay: 5 }
const friday = '2027-01-08T18:00:00Z'
let seller = '', buyer = '', staff = '', kitchenId = '', dishId = ''

before(async () => {
  // Links contain the port, so pick a free one before creating the app.
  const probe = createServer().listen(0, '127.0.0.1'); await once(probe, 'listening')
  const { port } = probe.address() as AddressInfo
  probe.close(); await once(probe, 'close')
  base = `http://127.0.0.1:${port}`
  server = createApp({ db, baseUrl: base, now: () => clock, findPostcode: async p => places[p] })
  server.listen(port, '127.0.0.1'); await once(server, 'listening')

  seller = await account('seller'); buyer = await account('buyer'); await account('staff')
  db.prepare("UPDATE users SET isAdmin = 1 WHERE email = 'staff@example.com'").run()
  staff = (await post('/auth/sign-in', { email: 'staff@example.com', password: 'long-enough-1' })).body.token
  kitchenId = (await ok('save_kitchen', kitchen, seller)).id
  dishId = (await ok('save_dish', dish, seller)).id
})
after(() => { server.closeAllConnections(); server.close() })

const order = (extra = {}) => ({ kitchenId, items: [{ dishId, quantity: 1 }], fulfilment: 'pickup', dueAt: friday, ...extra })

test('a kitchen is hidden until staff approve its documents', async () => {
  const documents = { registrationRef: 'R1', hygieneCertificateRef: 'H1', insuranceRef: 'I1', documentsExpire: '2027-12-01', sellerIsResponsible: true }
  assert.equal((await ok('search_kitchens', { postcode: 'E17 9QT' })).kitchens.length, 0)
  await fails('review_kitchen', { kitchenId, decision: 'approve', message: 'ok' }, staff, /submitted documents/)
  await ok('submit_kitchen_documents', documents, seller)
  await fails('review_kitchen', { kitchenId, decision: 'approve', message: 'ok' }, seller, /does not allow/)
  await ok('review_kitchen', { kitchenId, decision: 'approve', message: 'ok' }, staff)
  assert.equal((await ok('search_kitchens', { postcode: 'E17 9QT' })).kitchens.length, 1)
  assert.equal((await ok('search_kitchens', { postcode: 'M1 1AE' })).kitchens.length, 0)
})

test('every allergen needs an answer', async () => {
  const { celery: _, ...missing } = answers() as Record<string, string>
  await fails('save_dish', { ...dish, allergens: missing }, seller, /celery/)
  await fails('save_dish', { ...dish, allergens: answers() }, seller, /none of the 14/)
  await fails('save_dish', { ...dish, allergens: answers({ gluten: 'may_contain' }) }, seller, /which cereals/)
  const avoid = async (a: string) => (await ok('search_kitchens', { postcode: 'E17 7JN', avoidAllergens: [a] })).kitchens.length
  assert.deepEqual([await avoid('fish'), await avoid('milk')], [0, 1])
})

test("the seller's home address stays private until the order is accepted", async () => {
  const shown = JSON.stringify([await ok('search_kitchens', { postcode: 'E17 7JN' }), await ok('get_kitchen', { kitchenId })])
  assert.doesNotMatch(shown, /Secret|51\.5843|7JN/)
  const placed = await ok('place_order', order(), buyer)
  await pay(placed)
  assert.equal((await ok('get_order', { orderId: placed.id }, buyer)).pickup, null)
  await ok('respond_to_order', { orderId: placed.id, accept: true }, seller)
  assert.match((await ok('get_order', { orderId: placed.id }, buyer)).pickup.address, /7 Secret Road/)
  await ok('update_order_status', { orderId: placed.id, status: 'cooking' }, seller)
  await fails('update_order_status', { orderId: placed.id, status: 'completed' }, seller, /Next step: ready/)
  await ok('update_order_status', { orderId: placed.id, status: 'ready' }, seller)
  await fails('update_order_status', { orderId: placed.id, status: 'out_for_delivery' }, seller, /Next step: completed/)
  await ok('update_order_status', { orderId: placed.id, status: 'completed' }, seller)
  await ok('review_order', { orderId: placed.id, rating: 5 }, buyer)
  await fails('review_order', { orderId: placed.id, rating: 1 }, buyer, /already/)
})

test('notice, opening hours, distance and portions are enforced', async () => {
  await fails('place_order', order({ dueAt: '2027-01-05T09:00:00Z' }), buyer, /notice/)
  await fails('place_order', order({ dueAt: '2027-01-06T18:00:00Z' }), buyer, /not open/)
  await fails('place_order', order({ dueAt: '2027-01-08T20:01:00Z' }), buyer, /not open/)
  await fails('place_order', order({ fulfilment: 'delivery', deliveryAddress: '1 Far Street', deliveryPostcode: 'M1 1AE' }), buyer, /that far/)
  await fails('place_order', order({ items: [{ dishId, quantity: 3 }, { dishId, quantity: 3 }] }), buyer, /Only 4/)
  const held = await ok('place_order', order({ items: [{ dishId, quantity: 4 }] }), buyer)
  await fails('place_order', order(), buyer, /Only 0/)
  clock = new Date(clock.getTime() + 31 * 60_000)
  assert.equal((await pay(held)).status, 409)
  await ok('cancel_order', { orderId: (await ok('place_order', order(), buyer)).id }, buyer)
})

test('unpaid orders never reach the kitchen, and an allergy note must be confirmed', async () => {
  const placed = await ok('place_order', order({ allergyNote: 'Severe peanut allergy' }), buyer)
  const page = await (await fetch(placed.paymentUrl)).text()
  assert.match(page, /Contains fish\./)
  assert.doesNotMatch(page, /none of the 14/)
  assert.equal((await ok('list_kitchen_orders', {}, seller)).orders.length, 0)
  await fails('respond_to_order', { orderId: placed.id, accept: true }, seller, /not found/)
  assert.equal((await pay(placed)).status, 200)
  assert.equal((await pay(placed)).status, 200)
  const [seen] = (await ok('list_kitchen_orders', {}, seller)).orders
  assert.equal(seen.allergyNote, 'Severe peanut allergy')
  assert.equal(seen.paymentUrl, null)
  await fails('respond_to_order', { orderId: placed.id, accept: true }, seller, /peanut/)
  await ok('respond_to_order', { orderId: placed.id, accept: false }, seller)
  assert.equal((await ok('get_order', { orderId: placed.id }, buyer)).payment, 'refunded')
})

test('live location is only shared during delivery, and only with that buyer', async () => {
  const placed = await ok('place_order', order({ fulfilment: 'delivery', deliveryAddress: '1 Near Street', deliveryPostcode: 'E17 9QT' }), buyer)
  assert.equal(placed.totalPence, 1000)
  await pay(placed)
  const at = { orderId: placed.id, lat: 51.58, lng: -0.02 }
  await ok('respond_to_order', { orderId: placed.id, accept: true }, seller)
  await fails('share_delivery_location', at, seller, /only shared/)
  for (const status of ['cooking', 'ready', 'out_for_delivery']) await ok('update_order_status', { orderId: placed.id, status }, seller)
  await ok('share_delivery_location', at, seller)
  assert.equal((await ok('get_order', { orderId: placed.id }, buyer)).courier.lat, 51.58)
  await fails('get_order', { orderId: placed.id }, staff, /not found/)
  await ok('update_order_status', { orderId: placed.id, status: 'completed' }, seller)
  assert.equal((await ok('get_order', { orderId: placed.id }, buyer)).courier, null)
})

test('last call reaches followers, once a day', async () => {
  await ok('follow_kitchen', { kitchenId, follow: true }, buyer)
  assert.equal((await ok('send_last_call', { message: 'Orders close at 6pm' }, seller)).sentTo, 1)
  await fails('send_last_call', { message: 'Again' }, seller, /24 hours/)
  assert.equal((await ok('list_notifications', {}, buyer)).notifications[0].body, 'Orders close at 6pm')
})

test('an assistant connects with OAuth, orders over MCP, and cannot exceed what was allowed', async () => {
  const unauthorised = await fetch(`${base}/mcp`, { method: 'POST' })
  assert.equal(unauthorised.status, 401)
  assert.match(unauthorised.headers.get('www-authenticate')!, /oauth-protected-resource/)
  assert.equal((await post('/oauth/register', { redirect_uris: ['http://evil.example/cb'] })).status, 400)
  const redirect_uri = 'https://assistant.example/cb'
  const { client_id } = (await post('/oauth/register', { client_name: '<b>Bot</b>', redirect_uris: [redirect_uri] })).body
  const verifier = 'v'.repeat(50)
  const query = { client_id, redirect_uri, response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), state: 's1', resource: `${base}/mcp` }
  const consent = await (await fetch(`${base}/oauth/authorize?${new URLSearchParams(query)}`)).text()
  assert.doesNotMatch(consent, /<b>Bot/)
  assert.equal((await fetch(`${base}/oauth/authorize?${new URLSearchParams({ ...query, redirect_uri: 'https://evil.example' })}`)).status, 400)
  const signIn = () => fetch(`${base}/oauth/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...query, email: 'buyer@example.com', password: 'long-enough-1', order: 'on', decision: 'allow' }) })
  const codeFrom = async () => new URL((await signIn()).headers.get('location')!).searchParams.get('code')!
  const exchange = (code: string, code_verifier = verifier) => post('/oauth/token', { grant_type: 'authorization_code', code, code_verifier, client_id, redirect_uri })
  assert.equal((await exchange(await codeFrom(), 'wrong')).status, 400)
  const code = await codeFrom()
  const tokens = (await exchange(code)).body
  assert.equal((await exchange(code)).status, 400, 'a code works once')
  const refresh = () => post('/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id })
  assert.equal((await refresh()).status, 200)
  assert.equal((await refresh()).status, 400, 'a refresh token works once')

  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } } }))
  const names = (await client.listTools()).tools.map(t => t.name)
  assert.ok(names.includes('place_order') && !names.includes('save_dish') && !names.includes('review_kitchen'))
  const result = await client.callTool({ name: 'place_order', arguments: order({ dueAt: '2027-01-09T18:00:00Z' }) }) as any
  const placed = JSON.parse(result.content[0].text)
  assert.equal(placed.status, 'awaiting_payment')
  assert.match(placed.paymentUrl, /\/pay\//)
  await client.close()
  await fails('save_dish', dish, tokens.access_token, /does not allow/)
})

test('deleting an account removes personal details and sign-ins', async () => {
  const token = await account('leaver')
  await post('/auth/delete-account', { email: 'leaver@example.com', password: 'long-enough-1' })
  await fails('list_my_orders', {}, token, /expired/)
  assert.equal(db.prepare("SELECT 1 FROM users WHERE email = 'leaver@example.com'").get(), undefined)
})

test('repeated wrong passwords are slowed down', async () => {
  const wrong = () => post('/auth/sign-in', { email: 'seller@example.com', password: 'nope' })
  for (let i = 0; i < 8; i++) assert.equal((await wrong()).status, 401)
  assert.equal((await wrong()).status, 429)
})
