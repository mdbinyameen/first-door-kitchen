import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, verify } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { notify, type Context } from '../src/actions.ts'
import { createApp } from '../src/app.ts'
import { resetLink, resetPassword } from '../src/auth.ts'
import { openDb } from '../src/db.ts'
import { applePush } from '../src/apns.ts'
import { configuredPush, firebasePush, routePush, sendAlerts } from '../src/push.ts'

const admin = await openDb(), name = `nearmade_push_${randomBytes(6).toString('hex')}`
await admin.run(`CREATE DATABASE ${name}`)
const url = new URL(process.env.DATABASE_URL ?? 'postgres://fdk:fdk@localhost:5433/fdk'); url.pathname = `/${name}`
const db = await openDb(url.href)
let clock = new Date('2027-01-04T10:00:00Z')
let sent: string[] = [], answer: (device: string) => 'sent' | 'gone' | 'refused' = () => 'sent'
const server = createApp({ db, baseUrl: 'http://test', now: () => clock, push: async (device, { title }) => { const result = answer(device); sent.push(`${device}: ${title}`); return result } })
const post = async (path: string, body: unknown, token?: string) => {
  const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json() as any }
}
const join = async (who: string) => {
  const { token } = (await post('/auth/sign-up', { email: `${who}@example.com`, password: 'long-enough-1', name: who })).body
  return { token: token as string, id: (await db.get('SELECT id FROM users WHERE email = ?', `${who}@example.com`))!.id as string }
}
const send = async (c: Context = server.context()) => { sent = []; const done = await sendAlerts(c); return { done, sent: sent.sort() } }
const tell = (id: string, title: string) => notify(server.context(), id, title, 'Details', {})
const devices = async (id: string) => (await db.all('SELECT token FROM devices WHERE userId = ? ORDER BY token', id)).map(d => d.token)

before(async () => { server.listen(0, '127.0.0.1'); await once(server, 'listening') })
after(async () => { server.close(); await db.close(); await admin.run(`DROP DATABASE ${name}`); await admin.close() })

test('each message reaches every phone of its owner once, even with two servers', async () => {
  const a = await join('a'), b = await join('b')
  for (const device of ['a1', 'a2']) assert.equal((await post('/auth/device', { device }, a.token)).status, 200)
  await post('/auth/device', { device: 'b1' }, b.token)
  await tell(a.id, 'New order')
  sent = []
  await Promise.all([sendAlerts(server.context()), sendAlerts(server.context())])
  assert.deepEqual(sent.sort(), ['a1: New order', 'a2: New order'])
  assert.deepEqual((await send()).sent, [])
  // The next person to sign in on a phone takes it over.
  await post('/auth/device', { device: 'a1' }, b.token)
  assert.deepEqual(await devices(a.id), ['a2'])
})

test('a failure is tried again, old messages are not sent, and removed apps are forgotten', async () => {
  const c = await join('c')
  await post('/auth/device', { device: 'c1' }, c.token); await post('/auth/device', { device: 'c2' }, c.token)
  await tell(c.id, 'First')
  answer = () => { throw new Error('Firebase is down') }
  assert.equal((await send()).done, false)
  answer = device => device === 'c1' ? 'gone' : 'sent'
  assert.deepEqual(await send(), { done: true, sent: ['c1: First', 'c2: First'] })
  assert.deepEqual(await devices(c.id), ['c2'])
  await tell(c.id, 'Late'); clock = new Date(clock.getTime() + 2 * 3600_000)
  assert.deepEqual((await send()).sent, [])
})

test('only a signed-in app can add a phone, and it goes with the password or the account', async () => {
  assert.equal((await post('/auth/device', { device: 'x' })).status, 401)
  const d = await join('d')
  assert.equal((await post('/auth/device', { device: '' }, d.token)).status, 400)
  await post('/auth/device', { device: 'd1' }, d.token)
  await resetPassword(db, (await resetLink(db, 'http://test', 'd@example.com')).split('/').pop()!, 'another-long-1')
  assert.deepEqual(await devices(d.id), [])
  const { token } = (await post('/auth/sign-in', { email: 'd@example.com', password: 'another-long-1' })).body
  await post('/auth/device', { device: 'd2' }, token)
  assert.equal((await post('/auth/delete-account', { email: 'd@example.com', password: 'another-long-1' })).status, 200)
  assert.deepEqual(await devices(d.id), [])
})

test('Firebase gets a signed request, one sign-in serves many alerts, and its answers are understood', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  let signIns = 0, status = 200, last: any
  const push = firebasePush(JSON.stringify({ project_id: 'p', client_email: 'e@p', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }), async (to, init) => {
    if (String(to).includes('oauth2')) {
      signIns++
      const [head, body, signature] = (init!.body as URLSearchParams).get('assertion')!.split('.')
      assert.ok(verify('RSA-SHA256', Buffer.from(`${head}.${body}`), publicKey, Buffer.from(signature, 'base64url')))
      return Response.json({ access_token: 'key', expires_in: 3600 })
    }
    last = { to, headers: init!.headers, body: JSON.parse(String(init!.body)) }
    return new Response('{}', { status })
  })
  const alert = { title: 'New order', body: 'Details' }
  assert.equal(await push('phone', alert), 'sent')
  assert.equal(last.to, 'https://fcm.googleapis.com/v1/projects/p/messages:send')
  assert.equal(last.headers.authorization, 'Bearer key')
  assert.deepEqual(last.body.message.data, alert)
  status = 404; assert.equal(await push('phone', alert), 'gone')
  status = 400; assert.equal(await push('phone', alert), 'refused')
  status = 503; await assert.rejects(push('phone', alert), /503/)
  assert.equal(signIns, 1)
  assert.throws(() => firebasePush('{}'), /whole key file/)
})

test('APNs uses a signed provider token, keeps order details private and handles Apple responses', async () => {
  assert.equal(configuredPush({}), undefined)
  assert.throws(() => configuredPush({ APNS_KEY_ID: 'key' }), /together/)
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  let response: { status: number; reason?: string } = { status: 200 }, token = '', requests = 0
  const apple = applePush('team', 'key', privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), true, async (origin, headers, body) => {
    requests++
    assert.equal(origin, 'https://api.sandbox.push.apple.com')
    assert.equal(headers[':path'], '/3/device/00aa')
    assert.equal(headers['apns-topic'], 'com.nearmade.app')
    assert.equal(headers['apns-push-type'], 'alert')
    assert.match(headers.authorization, /^bearer /)
    if (token) assert.equal(headers.authorization, token)
    token = headers.authorization
    const [head, claim, signature] = token.slice(7).split('.')
    assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), { alg: 'ES256', kid: 'key' })
    assert.equal(JSON.parse(Buffer.from(claim, 'base64url').toString()).iss, 'team')
    assert.ok(verify('sha256', Buffer.from(`${head}.${claim}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')))
    assert.ok(JSON.parse(body).aps.alert.body)
    assert.doesNotMatch(body, /private/)
    return response
  })
  const alert = { title: 'private', body: 'private' }
  assert.equal(await apple('apns:invalid', alert), 'gone')
  assert.equal(requests, 0)
  assert.equal(await apple('apns:00aa', alert), 'sent')
  response = { status: 410 }
  assert.equal(await apple('apns:00aa', alert), 'gone')
  response = { status: 400, reason: 'BadDeviceToken' }
  assert.equal(await apple('apns:00aa', alert), 'gone')
  response = { status: 503 }
  await assert.rejects(apple('apns:00aa', alert), /503/)
})

test('alerts wait for the correct provider without blocking other phones', async () => {
  const ios = await join('ios'), android = await join('android')
  await post('/auth/device', { device: 'apns:00aa' }, ios.token)
  await post('/auth/device', { device: 'firebase' }, android.token)
  await tell(ios.id, 'For Apple')
  await tell(android.id, 'For Google')
  const c = server.context()
  answer = () => 'sent'
  assert.deepEqual((await send({ ...c, push: routePush(c.push, undefined) })).sent, ['firebase: For Google'])
  assert.deepEqual((await send({ ...c, push: routePush(undefined, c.push) })).sent, ['apns:00aa: For Apple'])
  await post('/auth/device', { device: 'firebase' }, ios.token)
  await tell(ios.id, 'Both')
  const routes: string[] = []
  const push = routePush(async d => { routes.push('google ' + d); return 'gone' }, async () => { throw new Error('APNs down') })
  assert.equal((await send({ ...c, push })).done, false)
  assert.deepEqual(routes, ['google firebase'])
  assert.deepEqual((await send({ ...c, push: routePush(undefined, c.push) })).sent, ['apns:00aa: Both'])
})
