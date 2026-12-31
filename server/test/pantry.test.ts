import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { allergenNames } from '../src/actions.ts'
import sharp from 'sharp'
import type { Bill, RecipeDraft } from '../src/ai.ts'
import { createApp } from '../src/app.ts'
import { openDb } from '../src/db.ts'

const admin = await openDb()
const name = `nearmade_pantry_${process.pid}`
await admin.run(`CREATE DATABASE ${name}`)
const url = new URL(process.env.DATABASE_URL ?? 'postgres://fdk:fdk@localhost:5433/fdk'); url.pathname = `/${name}`
const db = await openDb(url.href)
let suggested: RecipeDraft = { items: [] }, asked: any
let bill: Bill
const photo = (await sharp({ create: { width: 200, height: 400, channels: 3, background: 'white' } }).jpeg().toBuffer()).toString('base64')
const server = createApp({
  db, baseUrl: 'http://test', now: () => new Date('2027-01-04T10:00:00Z'), findPostcode: async () => ({ lat: 51.58, lng: -0.02 }),
  writeRecipe: async from => { asked = from; return suggested },
  readBill: async () => bill, findFoodBusinesses: async () => [],
})
let seller = '', buyer = '', other = '', kitchenId = '', biryani = '', dal = ''

const post = async (path: string, body: unknown, token?: string) => {
  const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json() as any }
}
const ok = async (action: string, input: unknown, token = seller) => {
  const r = await post(`/api/${action}`, input, token)
  assert.equal(r.status, 200, `${action}: ${r.body.error}`)
  return r.body
}
const fails = async (action: string, input: unknown, pattern: RegExp, token = seller) => {
  const r = await post(`/api/${action}`, input, token)
  assert.notEqual(r.status, 200, `${action} should fail`)
  assert.match(r.body.error, pattern)
}
const account = async (name: string) => (await post('/auth/sign-up', { email: `${name}@example.com`, password: 'long-enough-1', name })).body.token as string
const dish = (name: string, pricePence: number) => ({ name, description: 'Home made', pricePence, ingredients: 'Rice', allergens: { ...Object.fromEntries(allergenNames.map(a => [a, 'does_not_contain'])), milk: 'contains' }, portionsPerDay: 100 })
const item = async (name: string) => (await ok('get_pantry', {})).items.find((i: any) => i.name === name)
const buy = async (quantity: number) => {
  const order = await ok('place_order', { kitchenId, items: [{ dishId: biryani, quantity }], fulfilment: 'pickup', dueAt: '2027-01-08T18:00:00Z' }, buyer)
  await fetch(order.paymentUrl.replace('http://test', `http://127.0.0.1:${(server.address() as AddressInfo).port}`), { method: 'POST' })
  return order.id as string
}

before(async () => {
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  seller = await account('seller'); buyer = await account('buyer'); other = await account('other')
  const kitchen = { name: 'Test Kitchen', about: 'Home food', cuisine: 'Indian', address: '7 Road', postcode: 'E17 7JN', openDays: [5], openFrom: '11:00', openTo: '20:00', noticeHours: 24, offersDelivery: false, deliveryRadiusKm: 0, deliveryFeePence: 0, minimumOrderPence: 0 }
  kitchenId = (await ok('save_kitchen', kitchen)).id
  await ok('save_kitchen', { ...kitchen, name: 'Other Kitchen' }, other)
  biryani = (await ok('save_dish', dish('Biryani', 900))).id
  dal = (await ok('save_dish', dish('Dal', 400))).id
  await db.run("UPDATE kitchens SET status = 'live', documentsExpire = '2027-12-01' WHERE id = ?", kitchenId)
})
after(async () => {
  server.closeAllConnections(); server.close()
  await db.close(); await admin.run(`DROP DATABASE ${name}`); await admin.close()
})

test('a recipe adds missing ingredients to stock and gives a cost once prices are known', async () => {
  await ok('save_stock_item', { name: 'Rice', unit: 'g', amount: 5000, lowAt: 1000, pricePence: 1000, priceAmount: 5000 })
  const saved = await ok('save_recipe', { dishId: biryani, portions: 10, items: [{ name: 'rice', unit: 'g', amount: 1000 }, { name: 'Oil', unit: 'ml', amount: 100 }] })
  assert.equal(saved.items.length, 2, 'rice matched whatever its capitals')
  assert.equal(saved.recipes[0].costPerPortionPence, null, 'oil has no price yet')
  await ok('save_stock_item', { itemId: (await item('Oil')).id, name: 'Oil', unit: 'ml', amount: 1000, pricePence: 200, priceAmount: 1000 })
  assert.equal((await ok('get_pantry', {})).recipes[0].costPerPortionPence, 22)
  await fails('save_recipe', { dishId: dal, portions: 4, items: [{ name: 'Rice', unit: 'each', amount: 1 }] }, /measures Rice in g/)
  await fails('save_recipe', { dishId: dal, portions: 4, items: [{ name: 'Rice', unit: 'g', amount: 1 }, { name: 'RICE', unit: 'g', amount: 1 }] }, /twice/)
  await fails('save_stock_item', { name: 'RICE', unit: 'g', amount: 1 }, /already/)
  await fails('remove_stock_item', { itemId: (await item('Rice')).id }, /Biryani uses this/)
  await fails('save_stock_item', { itemId: (await item('Rice')).id, name: 'Rice', unit: 'ml', amount: 1 }, /can't change/)
})

test("one seller cannot see or change another seller's stock or recipes", async () => {
  const rice = await item('Rice')
  assert.deepEqual((await ok('get_pantry', {}, other)).items, [])
  await fails('save_stock_item', { itemId: rice.id, name: 'Mine', unit: 'g', amount: 0 }, /not found/, other)
  await fails('remove_stock_item', { itemId: rice.id }, /not found/, other)
  await fails('save_recipe', { dishId: biryani, portions: 1, items: [] }, /not found/, other)
  await fails('draft_recipe', { dishId: biryani }, /not found/, other)
  await fails('estimate_order', { dishes: [{ dishId: biryani, portions: 1 }] }, /not found/, other)
  assert.doesNotMatch(JSON.stringify(await ok('get_kitchen', { kitchenId }, buyer)), /recipe|Oil/)
})

test('accepting sets stock aside, cancelling frees it, completing uses it', async () => {
  const first = await buy(20)
  assert.equal((await item('Rice')).reserved, 0, 'a new order reserves nothing')
  await ok('respond_to_order', { orderId: first, accept: true })
  assert.deepEqual([(await item('Rice')).reserved, (await item('Rice')).free, (await item('Rice')).low], [2000, 3000, false])
  const second = await buy(25)
  await ok('respond_to_order', { orderId: second, accept: true })
  assert.equal((await item('Rice')).low, true)
  const warnings = async () => (await ok('list_notifications', {})).notifications.filter((n: any) => n.title === 'Stock is running low')
  assert.deepEqual((await warnings()).map((n: any) => n.body), ['After this order you are low on: Rice.'])
  await ok('cancel_accepted_order', { orderId: second, reason: 'Ill' })
  assert.equal((await item('Rice')).reserved, 2000)
  for (const status of ['cooking', 'ready']) await ok('update_order_status', { orderId: first, status })
  await ok('update_order_status', { orderId: first, status: 'completed', pin: (await ok('get_order', { orderId: first }, buyer)).pin })
  assert.deepEqual([(await item('Rice')).amount, (await item('Rice')).reserved, (await item('Oil')).amount], [3000, 0, 800])
})

test('a party estimate says what to buy, and never hides a missing recipe or price', async () => {
  const party = await ok('estimate_order', { dishes: [{ dishId: biryani, portions: 50 }] })
  const rice = party.items.find((i: any) => i.name === 'Rice')
  assert.deepEqual(rice, { name: 'Rice', unit: 'g', needed: 5000, free: 3000, buy: 2000, costPence: 1000 })
  assert.deepEqual([party.menuPence, party.costPence, party.buyPence], [45000, 1100, 400])
  const mixed = await ok('estimate_order', { dishes: [{ dishId: biryani, portions: 50 }, { dishId: dal, portions: 50 }] })
  assert.deepEqual([mixed.costPence, mixed.withoutRecipe], [null, ['Dal']])
  await ok('save_recipe', { dishId: dal, portions: 10, items: [{ name: 'Lentils', unit: 'g', amount: 800 }] })
  const unpriced = await ok('estimate_order', { dishes: [{ dishId: dal, portions: 10 }] })
  assert.deepEqual([unpriced.costPence, unpriced.withoutPrice], [null, ['Lentils']])
})

test('a suggested recipe is not saved, and drops amounts that could not be saved', async () => {
  suggested = { items: [{ name: 'Rice', unit: 'g', amount: 900 }, { name: 'Oil', unit: 'g', amount: 50 }, { name: 'Salt', unit: 'g', amount: 0 }] }
  const made = await ok('draft_recipe', { dishId: biryani, portions: 9 })
  assert.deepEqual(made, { portions: 9, items: [suggested.items[0]] })
  assert.ok(asked.stock.includes('Rice (g)'))
  assert.equal((await ok('get_pantry', {})).recipes[0].portions, 10)
})

test('a bill is read, checked, then added to stock and costs', async () => {
  const line = (name: string, unit: 'g' | 'each', amount: number | null, pricePence: number, forCooking = true) => ({ name, unit, amount, pricePence, forCooking })
  bill = { isBill: true, shop: 'Corner Shop', day: '2027-01-03', items: [line('Rice', 'g', 10000, 1500), line('Eggs', 'each', null, 250), line('Bin bags', 'each', 1, 100, false), line('Smudge', 'g', 1, 0)], totalPence: 1850 }
  const read = await ok('read_bill', { photo })
  assert.deepEqual([read.items.length, read.addsUp, read.items[1].amount], [3, true, null])
  bill = { ...bill, day: '03/01/27', totalPence: 2000 }
  const wrong = await ok('read_bill', { photo })
  assert.deepEqual([wrong.day, wrong.addsUp], [null, false])
  bill = { ...bill, isBill: false }
  await fails('read_bill', { photo }, /look like a bill/)

  const before = (await item('Rice')).amount
  const items = [{ name: 'rice', unit: 'g', amount: 10000, pricePence: 1500 }, { name: 'Eggs', unit: 'each', amount: 12, pricePence: 250 }]
  await fails('save_bill', { day: '2027-01-05', items }, /Check the date/)
  await fails('save_bill', { day: '2027-01-03', items: [items[1], { name: 'Oil', unit: 'g', amount: 1, pricePence: 1 }] }, /measures Oil in ml/)
  assert.equal(await item('Eggs'), undefined, 'a refused bill saves nothing')
  assert.equal((await ok('save_bill', { day: '2027-01-03', shop: 'Corner Shop', items })).pence, 1750)
  assert.deepEqual([(await item('Rice')).amount, (await item('Rice')).pricePence, (await item('Eggs')).amount], [before + 10000, 1500, 12])
})

test('the month shows sales, commission, costs and profit, for the owner only', async () => {
  const gas = (await ok('add_cost', { day: '2027-01-02', kind: 'gas', pence: 500 })).id
  await ok('add_cost', { day: '2026-12-31', kind: 'travel', pence: 999 })
  await db.run("UPDATE orders SET commissionPence = 1800 WHERE status = 'completed'")
  const money = await ok('get_money', {})
  assert.deepEqual([money.month, money.orderCount, money.salesPence, money.commissionPence, money.costsPence, money.profitPence], ['2027-01', 1, 18000, 1800, 2250, 13950])
  assert.deepEqual(money.byKind, [{ kind: 'groceries', pence: 1750 }, { kind: 'gas', pence: 500 }])
  // 100 g of rice at £15 for 10 kg and 10 ml of oil at £2 a litre is 17p a portion.
  assert.deepEqual(money.dishes, [{ name: 'Biryani', portions: 20, salesPence: 18000, ingredientsPence: 340 }])
  assert.equal((await ok('get_money', { month: '2026-12' })).costsPence, 999)
  await fails('remove_cost', { costId: gas }, /not found/, other)
  await ok('remove_cost', { costId: gas })
  assert.equal((await ok('get_money', {})).costsPence, 1750)
  assert.equal((await ok('get_money', {}, other)).salesPence, 0)
})
