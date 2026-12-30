import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { ActionError, type Scope, type User } from './actions.ts'
import type { Db } from './db.ts'

const derive = promisify(scrypt) as (password: string, salt: string, length: number) => Promise<Buffer>
const hash = (value: string) => createHash('sha256').update(value).digest('base64url')
const appSession = 90 * 86400_000
export const accessLife = 3600_000

export type Kind = 'app' | 'access' | 'refresh' | 'code'
type TokenRow = { userId: string; kind: Kind; clientId: string; scopes: string; expiresAt: number; redirectUri: string | null; challenge: string | null }

export function issue(db: Db, kind: Kind, userId: string, clientId: string, scopes: Scope[], life: number, code?: { redirectUri: string; challenge: string }) {
  const token = randomBytes(32).toString('base64url')
  db.prepare('DELETE FROM tokens WHERE expiresAt < ?').run(Date.now())
  db.prepare('INSERT INTO tokens (hash, userId, kind, clientId, scopes, expiresAt, redirectUri, challenge) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(hash(token), userId, kind, clientId, scopes.join(' '), Date.now() + life, code?.redirectUri ?? null, code?.challenge ?? null)
  return token
}

/** Codes and refresh tokens work once, so they are deleted as they are read. */
export function consume(db: Db, token: string, kind: 'code' | 'refresh') {
  return db.prepare('DELETE FROM tokens WHERE hash = ? AND kind = ? AND expiresAt > ? RETURNING *').get(hash(token), kind, Date.now()) as TokenRow | undefined
}

export function userFor(db: Db, header: string | undefined) {
  const token = header?.match(/^Bearer (.+)$/i)?.[1]
  if (!token) return undefined
  const row = db.prepare(`SELECT users.id, users.name, tokens.scopes, tokens.kind FROM tokens JOIN users ON users.id = tokens.userId
    WHERE hash = ? AND kind IN ('app', 'access') AND expiresAt > ?`).get(hash(token), Date.now()) as { id: string; name: string; scopes: string; kind: Kind } | undefined
  if (!row) throw new ActionError('Your sign-in has expired. Sign in again.', 401)
  return { id: row.id, name: row.name, scopes: row.scopes.split(' ') as Scope[], kind: row.kind } satisfies User & { kind: Kind }
}

// shortcut: attempt counts live in memory; move them to the database when more than one server runs.
const failures = new Map<string, { count: number; until: number }>()

export async function checkPassword(db: Db, emailInput: unknown, password: unknown) {
  const email = String(emailInput ?? '').trim().toLowerCase()
  const failed = failures.get(email)
  if (failed && failed.until > Date.now() && failed.count >= 8) throw new ActionError('Too many attempts. Wait 15 minutes.', 429)
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as { id: string; password: string; isAdmin: number } | undefined
  const [salt, key] = (user?.password ?? `none:${'0'.repeat(128)}`).split(':')
  const matches = timingSafeEqual(await derive(String(password ?? '').slice(0, 200), salt, 64), Buffer.from(key, 'hex'))
  if (!user || !matches) {
    if (failures.size > 10_000) failures.clear()
    failures.set(email, { count: (failed && failed.until > Date.now() ? failed.count : 0) + 1, until: Date.now() + 15 * 60_000 })
    throw new ActionError('Email or password is wrong.', 401)
  }
  failures.delete(email)
  return user
}

export async function signUp(db: Db, input: Record<string, unknown>) {
  const email = String(input.email ?? '').trim().toLowerCase()
  const password = String(input.password ?? '')
  const name = String(input.name ?? '').trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new ActionError('Enter a valid email address.')
  if (password.length < 10 || password.length > 200) throw new ActionError('Use a password with at least 10 characters.')
  if (!name || name.length > 80) throw new ActionError('Enter your name.')
  const salt = randomBytes(16).toString('hex')
  const stored = `${salt}:${(await derive(password, salt, 64)).toString('hex')}`
  const result = db.prepare('INSERT OR IGNORE INTO users (id, email, password, name) VALUES (?, ?, ?, ?)').run(randomUUID(), email, stored, name)
  if (!result.changes) throw new ActionError('An account with this email already exists. Sign in instead.', 409)
  return signIn(db, input)
}

export async function signIn(db: Db, input: Record<string, unknown>) {
  const user = await checkPassword(db, input.email, input.password)
  return { token: issue(db, 'app', user.id, 'app', user.isAdmin ? ['order', 'kitchen', 'admin'] : ['order', 'kitchen'], appSession) }
}

/** Orders stay for the kitchen's records, with the buyer's personal details removed. */
export async function deleteAccount(db: Db, input: Record<string, unknown>) {
  const { id } = await checkPassword(db, input.email, input.password)
  const open = db.prepare(`SELECT 1 FROM orders JOIN kitchens ON kitchens.id = orders.kitchenId
    WHERE (buyerId = ? OR ownerId = ?) AND orders.status IN ('placed', 'accepted', 'cooking', 'ready', 'out_for_delivery')`).get(id, id)
  if (open) throw new ActionError('Finish or cancel your open orders first.', 409)
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare('DELETE FROM tokens WHERE userId = ?').run(id)
    db.prepare('DELETE FROM follows WHERE userId = ? OR kitchenId IN (SELECT id FROM kitchens WHERE ownerId = ?)').run(id, id)
    db.prepare('DELETE FROM notifications WHERE userId = ?').run(id)
    db.prepare('DELETE FROM drafts WHERE userId = ?').run(id)
    db.prepare(`DELETE FROM photos WHERE id IN (SELECT photoId FROM kitchens WHERE ownerId = ?
      UNION SELECT dishes.photoId FROM dishes JOIN kitchens ON kitchens.id = dishes.kitchenId WHERE ownerId = ?)`).run(id, id)
    db.prepare('UPDATE dishes SET photoId = NULL WHERE kitchenId IN (SELECT id FROM kitchens WHERE ownerId = ?)').run(id)
    db.prepare('UPDATE orders SET deliveryAddress = NULL, note = NULL, allergyNote = NULL WHERE buyerId = ?').run(id)
    db.prepare(`UPDATE kitchens SET status = 'suspended', photoId = NULL, name = 'Closed kitchen', about = '', address = '', postcode = '', lat = 0, lng = 0,
      registrationRef = NULL, hygieneCertificateRef = NULL, insuranceRef = NULL WHERE ownerId = ?`).run(id)
    db.prepare("UPDATE users SET email = ?, name = 'Deleted user', password = ? WHERE id = ?").run(`deleted-${id}`, `none:${'0'.repeat(128)}`, id)
    db.exec('COMMIT')
  } catch (error) { db.exec('ROLLBACK'); throw error }
  return { deleted: true }
}

export const challengeFor = hash
