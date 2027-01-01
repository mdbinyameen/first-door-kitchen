import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, test } from 'node:test'
import sharp from 'sharp'
import { day } from '../src/actions.ts'
import { createApp } from '../src/app.ts'
import { matching, runChecks, type FoodBusiness } from '../src/checks.ts'
import { openDb } from '../src/db.ts'

const admin = await openDb()
const name = `nearmade_checks_${process.pid}`
await admin.run(`CREATE DATABASE ${name}`)
const url = new URL(process.env.DATABASE_URL ?? 'postgres://fdk:fdk@localhost:5433/fdk'); url.pathname = `/${name}`
const db = await openDb(url.href)
let clock = new Date('2027-01-04T10:00:00Z')
let list: FoodBusiness[] = [], down = false
const server = createApp({ db, baseUrl: 'http://test', now: () => clock, findPostcode: async () => ({ lat: 51.58, lng: -0.02 }),
  findFoodBusinesses: async () => { if (down) throw new Error('list is down'); return list } })
const photo = (await sharp({ create: { width: 20, height: 20, channels: 3, background: 'white' } }).jpeg().toBuffer()).toString('base64')
const post = async (path: string, body: unknown, token?: string) => {
  const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json() as any }
}
const ok = async (action: string, input: unknown, token?: string) => { const r = await post(`/api/${action}`, input, token); assert.equal(r.status, 200, `${action}: ${r.body.error}`); return r.body }
const fails = async (action: string, input: unknown, token: string, pattern: RegExp) => { const r = await post(`/api/${action}`, input, token); assert.notEqual(r.status, 200); assert.match(r.body.error, pattern) }
let people = 0
const account = async () => (await post('/auth/sign-up', { email: `p${++people}@example.com`, password: 'long-enough-1', name: 'P' })).body.token as string
const kitchen = { name: 'Asha Bakes', about: 'a', cuisine: 'c', address: '1 Road', postcode: 'E17 7JN', openDays: [5], openFrom: '11:00', openTo: '20:00', noticeHours: 1, offersDelivery: false }
const documents = { registrationRef: 'r', hygieneCertificateRef: 'h', insuranceRef: 'i', documentsExpire: '2027-12-01', sellerIsResponsible: true }
const upload = async (token: string) => { for (const kind of ['hygiene', 'insurance']) await ok('save_kitchen_document', { kind, photo }, token) }
const entry = (change: Partial<FoodBusiness> = {}): FoodBusiness => ({ id: '1', name: 'Asha Bakes', postcode: 'E17', rating: '5', ...change })
const open = async (change = {}) => {
  const token = await account(), { id } = await ok('save_kitchen', { ...kitchen, ...change }, token)
  await upload(token)
  return { token, id: id as string, ...await ok('submit_kitchen_documents', documents, token) }
}
const mine = (k: { token: string }) => ok('get_my_kitchen', {}, k.token)
const later = async (days: number) => { clock = new Date(clock.getTime() + days * day); await runChecks(server.context()) }
let staff = ''

before(async () => {
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  await account(); await db.run('UPDATE users SET isAdmin = 1')
  staff = (await post('/auth/sign-in', { email: 'p1@example.com', password: 'long-enough-1' })).body.token
})
beforeEach(async () => { process.env.NEARMADE_AUTO_APPROVE = '1'; await db.run("UPDATE kitchens SET foodId = NULL, checkAt = NULL, status = 'draft'"); list = [entry()]; down = false; clock = new Date('2027-01-04T10:00:00Z') })
after(async () => { server.closeAllConnections(); server.close(); await db.close(); await admin.run(`DROP DATABASE ${name}`); await admin.close() })

test('names match loosely, postcodes strictly', () => {
  const ids = (list: FoodBusiness[], name = "The Asha's Bakes & Co Ltd") => matching(list, name, 'E17 7JN').map(b => b.id)
  assert.deepEqual(ids([entry({ name: 'ashas bakes and co' })]), ['1'])
  assert.deepEqual(ids([entry({ name: 'Ashas Bakes' })]), [])
  assert.deepEqual(ids([entry({ name: 'Ashas Bakes and Co', postcode: 'E17 9QT' })]), [])
  assert.deepEqual(ids([entry({ name: 'Ashas Bakes and Co' }), entry({ id: '2', name: 'Ashas Bakes and Co', postcode: 'E17 7JN' })]), ['2'])
})

test('test servers can opt into automatic approval and buyers see the rating', async () => {
  const k = await open()
  assert.deepEqual([k.status, k.waitingFor], ['live', []])
  const shown = await ok('get_kitchen', { kitchenId: k.id })
  assert.equal(shown.hygieneRating, '5 out of 5')
  // Both apps stop working if one of these is missing.
  assert.deepEqual([shown.rating, shown.reviewCount, shown.following, shown.paused], [null, 0, false, false])
})

test('unclear kitchens wait for staff with the reason', async () => {
  for (const [entries, reason] of [
    [[], /Not on the public/], [[entry({ rating: '2' })], /2 out of 5/], [[entry({ id: '3', rating: 'Exempt' })], /no usable/], [[entry({ id: '4' }), entry({ id: '5' })], /More than one/],
  ] as [FoodBusiness[], RegExp][]) {
    list = entries
    const k = await open()
    assert.equal(k.status, 'pending'); assert.match(k.waitingFor.join(), reason)
    const row = (await ok('list_kitchens_for_review', {}, staff)).kitchens.find((w: any) => w.id === k.id)
    assert.match(row.checkNotes, reason)
  }
})

test('one registration belongs to one kitchen, even at the same moment', async () => {
  const both = await Promise.all([open(), open()])
  assert.deepEqual(both.map(k => k.status).sort(), ['live', 'pending'])
  assert.match(both.flatMap(k => k.waitingFor).join(), /Another kitchen/)
})

test('when the public list is down the kitchen is checked again', async () => {
  down = true
  const k = await open(); assert.equal(k.status, 'pending')
  down = false; await later(1); assert.equal((await mine(k)).status, 'live')
})

test('a rating that drops pauses the kitchen, and staff can accept it', async () => {
  const k = await open()
  list = [entry({ rating: '1' })]; await later(7)
  assert.equal((await mine(k)).status, 'pending')
  await ok('review_kitchen', { kitchenId: k.id, decision: 'approve', message: 'Inspected again next week' }, staff)
  await later(7); assert.equal((await mine(k)).status, 'live')
  list = [entry({ rating: '0' })]; await later(7); assert.equal((await mine(k)).status, 'pending')
})

test('a listing that disappears tells staff but does not close the kitchen', async () => {
  const k = await open(); list = []; await later(7)
  assert.equal((await mine(k)).status, 'live')
  assert.ok((await ok('list_kitchens_for_review', {}, staff)).changed.some((c: any) => c.id === k.id))
})

test('documents stay private and must be real, dated and present', async () => {
  const token = await account(); await ok('save_kitchen', kitchen, token)
  await fails('submit_kitchen_documents', documents, token, /Add a photo/)
  await upload(token)
  await fails('submit_kitchen_documents', { ...documents, documentsExpire: '2099-01-01' }, token, /first document expires/)
  const { id } = await ok('get_my_kitchen', {}, token)
  await fails('get_kitchen_document', { kitchenId: id, kind: 'insurance' }, token, /does not allow/)
  assert.ok((await ok('get_kitchen_document', { kitchenId: id, kind: 'insurance' }, staff)).photo)
  assert.deepEqual(await db.all('SELECT event FROM staffAudit WHERE kitchenId = ?', id), [{ event: 'view_insurance' }])
  await ok('submit_kitchen_documents', documents, token)
  clock = new Date(clock.getTime() + day)
  await fails('submit_kitchen_documents', { ...documents, documentsExpire: '2027-12-30' }, token, /new document/)
  await upload(token); await ok('submit_kitchen_documents', { ...documents, documentsExpire: '2027-12-30' }, token)
})

test('sellers are reminded once at 30 days, 7 days and expiry', async () => {
  const k = await open()
  const reminders = async () => Number((await db.get("SELECT count(*) n FROM notifications WHERE kitchenId = ? AND title LIKE 'Your documents%'", k.id))!.n)
  await later(300); assert.equal(await reminders(), 0)
  await later(5); await later(1); assert.equal(await reminders(), 1)
  await later(20); await later(1); assert.equal(await reminders(), 2)
  await later(10); await later(1); assert.equal(await reminders(), 3)
})

test('illness reported by a recent buyer pauses the kitchen, a stranger cannot', async () => {
  const k = await open(), buyer = await account()
  const report = { kitchenId: k.id, kind: 'illness', reason: 'Sick after dinner' }
  await ok('report_kitchen', report, buyer); assert.equal((await mine(k)).status, 'live')
  const { id: buyerId } = (await db.get('SELECT id FROM users WHERE email = ?', `p${people}@example.com`))!
  await db.run("INSERT INTO orders (id, buyerId, kitchenId, status, createdAt, payment, payToken, fulfilment, dueAt, dueDay, items, subtotalPence, deliveryFeePence, totalPence) VALUES ('o1', ?, ?, 'completed', ?, 'paid', 't1', 'pickup', '', '', '[]', 1, 0, 1)", buyerId, k.id, clock.getTime())
  await ok('report_kitchen', report, buyer); assert.equal((await mine(k)).status, 'pending')
  // Sending documents again or waiting does not lift the pause. Only staff do.
  await ok('submit_kitchen_documents', documents, k.token); await later(2); assert.equal((await mine(k)).status, 'pending')
  await ok('review_kitchen', { kitchenId: k.id, decision: 'approve', message: 'Looked into it' }, staff)
  await later(7); assert.equal((await mine(k)).status, 'live')
})

test('new submissions and renewals wait for staff even after a clear match and daily rechecks', async () => {
  delete process.env.NEARMADE_AUTO_APPROVE
  const k = await open()
  assert.equal(k.status, 'pending')
  assert.match(k.waitingFor.join(), /Staff/)
  await later(2)
  assert.equal((await mine(k)).status, 'pending')
  assert.equal((await post('/api/get_kitchen', { kitchenId: k.id })).status, 404)
  const queue = (await ok('list_kitchens_for_review', {}, staff)).kitchens
  assert.equal(queue.find((row: any) => row.id === k.id).foodRating, '5')
  await ok('review_kitchen', { kitchenId: k.id, decision: 'approve', message: 'Approved' }, staff)
  await later(7)
  assert.equal((await mine(k)).status, 'live')
  await upload(k.token)
  await ok('submit_kitchen_documents', { ...documents, documentsExpire: '2027-12-31' }, k.token)
  await later(2)
  assert.equal((await mine(k)).status, 'pending')
})

test('production ignores automatic approval even after the public list recovers', async t => {
  const previous = process.env.NODE_ENV
  t.after(() => { if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous })
  process.env.NODE_ENV = 'production'
  down = true
  const k = await open()
  assert.match(k.waitingFor.join(), /Staff/)
  down = false
  await later(1)
  assert.equal((await mine(k)).status, 'pending')
})
