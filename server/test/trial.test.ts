import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { allergenNames } from '../src/actions.ts'
import { createApp } from '../src/app.ts'
import { runChecks } from '../src/checks.ts'
import { openDb } from '../src/db.ts'

const admin = await openDb(), name = `nearmade_test_${randomBytes(6).toString('hex')}`
await admin.run(`CREATE DATABASE ${name}`)
const url = new URL(process.env.DATABASE_URL ?? 'postgres://fdk:fdk@localhost:5433/fdk'); url.pathname = `/${name}`
const db = await openDb(url.href)
const server = createApp({ db, baseUrl: 'http://test', now: () => new Date('2027-01-04T10:00:00Z'), findPostcode: async () => ({ lat: 51.58, lng: -0.02 }),
  findFoodBusinesses: async () => { throw new Error('A trial must not look anyone up') }, trial: ['seller@example.com', 'buyer@example.com'] })
const address = (path: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`
const post = async (path: string, body: unknown, token?: string) => {
  const r = await fetch(address(path), { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json() as any }
}
const ok = async (action: string, input: unknown, token: string) => { const r = await post(`/api/${action}`, input, token); assert.equal(r.status, 200, `${action}: ${r.body.error}`); return r.body }
const join = (email: string) => post('/auth/sign-up', { email, password: 'long-enough-1', name: 'P' })
const kitchen = { name: 'Asha Bakes', about: 'a', cuisine: 'c', address: '1 Road', postcode: 'E17 7JN', openDays: [5], openFrom: '11:00', openTo: '20:00', noticeHours: 1, offersDelivery: false, accepts: ['cash'] }

before(async () => { server.listen(0, '127.0.0.1'); await once(server, 'listening') })
after(async () => { server.close(); await db.close(); await admin.run(`DROP DATABASE ${name}`); await admin.close() })

test('a trial is for invited people, needs no documents and says orders are pretend', async () => {
  assert.equal((await join('stranger@example.com')).status, 403)
  const seller = (await join(' Seller@example.com ')).body.token, buyer = (await join('buyer@example.com')).body.token

  const { id } = await ok('save_kitchen', kitchen, seller)
  assert.equal((await ok('save_kitchen', { ...kitchen, name: 'New name', address: '2 Road' }, seller)).status, 'live')
  await runChecks(server.context())
  const seen = await ok('get_kitchen', { kitchenId: id }, buyer)
  assert.equal(seen.documentsProvided, false)
  assert.equal(seen.hygieneRating, null)
  assert.match((await post('/api/save_kitchen_document', { kind: 'hygiene', photo: 'x' }, seller)).body.error, /trial/)
  assert.match((await post('/api/submit_kitchen_documents', { registrationRef: 'r', hygieneCertificateRef: 'h', insuranceRef: 'i', documentsExpire: '2027-12-01', sellerIsResponsible: true }, seller)).body.error, /trial/)

  const dish = await ok('save_dish', { name: 'Loaf', description: 'd', pricePence: 500, ingredients: 'flour', allergens: Object.fromEntries(allergenNames.map(a => [a, a === 'gluten' ? 'contains' : 'does_not_contain'])), allergenDetail: 'Wheat', portionsPerDay: 5 }, seller)
  const order = await ok('place_order', { kitchenId: id, items: [{ dishId: dish.id, quantity: 1 }], fulfilment: 'pickup', dueAt: '2027-01-08T18:00:00Z', payWith: 'cash' }, buyer)
  const page = await (await fetch(address(new URL(order.paymentUrl).pathname))).text()
  assert.match(page, /This is a trial/)
  assert.match(page, /Place pretend order/)
  assert.doesNotMatch(page, /in cash/)

  for (const path of ['/k/' + id, '/privacy', '/terms']) assert.match(await (await fetch(address(path))).text(), /This is a private trial/)

  await db.run("UPDATE kitchens SET status = 'suspended' WHERE id = ?", id)
  assert.equal((await ok('save_kitchen', kitchen, seller)).status, 'suspended')
})
