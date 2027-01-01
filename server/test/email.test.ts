import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, test } from 'node:test'
import { createApp } from '../src/app.ts'
import { resetLink } from '../src/auth.ts'
import { openDb } from '../src/db.ts'
import { resendEmail } from '../src/email.ts'

const admin = await openDb()
const name = `nearmade_email_${process.pid}`
await admin.run(`CREATE DATABASE ${name}`)
const url = new URL(process.env.DATABASE_URL ?? 'postgres://fdk:fdk@localhost:5433/fdk'); url.pathname = `/${name}`
const db = await openDb(url.href)
const probe = createServer().listen(0, '127.0.0.1'); await once(probe, 'listening')
const { port } = probe.address() as AddressInfo
probe.close(); await once(probe, 'close')
const base = `http://127.0.0.1:${port}`
const sent: { to: string; text: string }[] = []
let down = false
const sendEmail = async (to: string, _: string, text: string) => { if (down) throw new Error('Email is down'); sent.push({ to, text }) }
const server = createApp({ db, baseUrl: base, sendEmail, findPostcode: async () => ({ lat: 51.58, lng: -0.02 }), findFoodBusinesses: async () => [] }).listen(port, '127.0.0.1')
await once(server, 'listening')
after(async () => { server.close(); await db.close(); await admin.run(`DROP DATABASE ${name}`); await admin.close() })

const post = async (path: string, body: unknown, token?: string) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json() as any }
}
const join = async (email: string) => (await post('/auth/sign-up', { email, password: 'long-enough-1', name: 'A' })).body.token as string
const link = () => sent.at(-1)!.text.match(/http\S+/)![0]
const emails = async (count: number) => { for (let i = 0; i < 100 && sent.length < count; i++) await new Promise(done => setTimeout(done, 20)); assert.equal(sent.length, count) }
const kitchen = { name: 'K', about: 'a', cuisine: 'c', address: '1 Road', postcode: 'E17 7JN', openDays: [5], openFrom: '11:00', openTo: '20:00', noticeHours: 1, offersDelivery: false }

test('a new account confirms its email before it opens a kitchen', async () => {
  const token = await join('cook@example.com')
  const open = () => post('/api/save_kitchen', kitchen, token)
  down = true; assert.equal((await open()).status, 503); down = false
  const [first, again] = [await open(), await open()]
  assert.deepEqual([first.status, again.status], [403, 403]); assert.match(first.body.error, /cook@example\.com/)
  await emails(1)
  assert.equal((await fetch(link())).status, 200)
  assert.equal((await open()).status, 403, 'opening the link is not enough, because mail scanners do that')
  assert.equal((await fetch(link(), { method: 'POST' })).status, 200)
  assert.equal((await fetch(link(), { method: 'POST' })).status, 410)
  assert.equal((await open()).status, 200)
})

test('"Forgot password?" emails one link, and never shows who has an account', async () => {
  sent.length = 0
  const token = await join('buyer@example.com')
  const known = await post('/auth/forgot', { email: ' Buyer@example.com' }), unknown = await post('/auth/forgot', { email: 'nobody@example.com' })
  assert.deepEqual(known, unknown)
  await emails(1)
  assert.equal(sent[0].to, 'buyer@example.com')
  await post('/auth/forgot', { email: 'buyer@example.com' })
  await new Promise(done => setTimeout(done, 200)); await emails(1)
  assert.equal((await fetch(link(), { method: 'POST', body: new URLSearchParams({ password: 'brand-new-pass' }) })).status, 200)
  assert.equal((await post('/api/get_updates', {}, token)).status, 401)
  const now = (await post('/auth/sign-in', { email: 'buyer@example.com', password: 'brand-new-pass' })).body.token
  assert.equal((await post('/api/save_kitchen', kitchen, now)).status, 200, 'the emailed link also confirmed the address')
})

test('a password link made by staff does not confirm the email', async () => {
  await join('called@example.com')
  await fetch(await resetLink(db, base, 'called@example.com'), { method: 'POST', body: new URLSearchParams({ password: 'brand-new-pass' }) })
  const token = (await post('/auth/sign-in', { email: 'called@example.com', password: 'brand-new-pass' })).body.token
  assert.equal((await post('/api/save_kitchen', kitchen, token)).status, 403)
})

test('the email service gets the key and the message, and a refusal is an error', async () => {
  let asked: any, status = 200
  const send = resendEmail('key', 'Nearmade <a@b.c>', (async (url: string, init: any) => { asked = { url, ...init }; return new Response('{}', { status }) }) as typeof fetch)
  await send('x@example.com', 'Hi', 'Text')
  assert.equal(asked.url, 'https://api.resend.com/emails'); assert.equal(asked.headers.authorization, 'Bearer key')
  assert.deepEqual(JSON.parse(asked.body), { from: 'Nearmade <a@b.c>', to: ['x@example.com'], subject: 'Hi', text: 'Text' })
  status = 403; await assert.rejects(send('x@example.com', 'Hi', 'Text'), /403/)
})
