import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { ActionError, type Scope, type User } from './actions.ts'
import type { Db } from './db.ts'
import { removePhoto } from './photo.ts'

const derive = promisify(scrypt) as (password: string, salt: string, length: number) => Promise<Buffer>
const hash = (value: string) => createHash('sha256').update(value).digest('base64url')
const appSession = 90 * 86400_000
export const accessLife = 3600_000

export type Kind = 'app' | 'access' | 'refresh' | 'code' | 'reset'
type TokenRow = { userId: string; kind: Kind; clientId: string; scopes: string; expiresAt: number; redirectUri: string | null; challenge: string | null }

export async function issue(db: Db, kind: Kind, userId: string, clientId: string, scopes: Scope[], life: number, code?: { redirectUri: string; challenge: string }) {
  const token = randomBytes(32).toString('base64url')
  await db.run('DELETE FROM tokens WHERE expiresAt < ?', Date.now())
  await db.run('INSERT INTO tokens (hash, userId, kind, clientId, scopes, expiresAt, redirectUri, challenge) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    hash(token), userId, kind, clientId, scopes.join(' '), Date.now() + life, code?.redirectUri ?? null, code?.challenge ?? null)
  return token
}

/** Codes, refresh tokens and reset links work once, so they are deleted as they are read. */
export function consume(db: Db, token: string, kind: 'code' | 'refresh' | 'reset') {
  return db.get('DELETE FROM tokens WHERE hash = ? AND kind = ? AND expiresAt > ? RETURNING *', hash(token), kind, Date.now()) as Promise<TokenRow | undefined>
}

export async function userFor(db: Db, header: string | undefined) {
  const token = header?.match(/^Bearer (.+)$/i)?.[1]
  if (!token) return undefined
  const row = await db.get(`SELECT users.id, users.name, tokens.scopes, tokens.kind FROM tokens JOIN users ON users.id = tokens.userId
    WHERE hash = ? AND kind IN ('app', 'access') AND expiresAt > ?`, hash(token), Date.now()) as { id: string; name: string; scopes: string; kind: Kind } | undefined
  if (!row) throw new ActionError('Your sign-in has expired. Sign in again.', 401)
  return { id: row.id, name: row.name, scopes: row.scopes.split(' ') as Scope[], kind: row.kind } satisfies User & { kind: Kind }
}

export async function checkPassword(db: Db, emailInput: unknown, password: unknown) {
  const email = String(emailInput ?? '').trim().toLowerCase().slice(0, 200)
  const now = Date.now(), until = now + 15 * 60_000
  // Counted before the password is checked, so many guesses at once cannot slip past the limit.
  const tried = await db.get(`INSERT INTO signInFailures AS f VALUES (?, 1, ?) ON CONFLICT (email) DO UPDATE SET
    count = CASE WHEN f.until < ? THEN 1 ELSE f.count + 1 END,
    until = CASE WHEN f.until < ? OR f.count < 8 THEN excluded.until ELSE f.until END RETURNING count`, email, until, now, now)
  if (tried!.count > 8) throw new ActionError('Too many attempts. Wait 15 minutes.', 429)
  const user = await db.get('SELECT * FROM users WHERE email = ?', email) as { id: string; password: string; isAdmin: number } | undefined
  const [salt, key] = (user?.password ?? `none:${'0'.repeat(128)}`).split(':')
  const matches = timingSafeEqual(await derive(String(password ?? '').slice(0, 200), salt, 64), Buffer.from(key, 'hex'))
  if (!user || !matches) throw new ActionError('Email or password is wrong.', 401)
  await db.run('DELETE FROM signInFailures WHERE email = ? OR until < ?', email, now)
  return user
}

async function lock(password: string) {
  if (password.length < 10 || password.length > 200) throw new ActionError('Use a password with at least 10 characters.')
  const salt = randomBytes(16).toString('hex')
  return `${salt}:${(await derive(password, salt, 64)).toString('hex')}`
}

export async function signUp(db: Db, input: Record<string, unknown>) {
  const email = String(input.email ?? '').trim().toLowerCase()
  const password = String(input.password ?? '')
  const name = String(input.name ?? '').trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new ActionError('Enter a valid email address.')
  if (!name || name.length > 80) throw new ActionError('Enter your name.')
  const stored = await lock(password)
  const added = await db.run('INSERT INTO users (id, email, password, name) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', randomUUID(), email, stored, name)
  if (!added) throw new ActionError('An account with this email already exists. Sign in instead.', 409)
  return signIn(db, input)
}

export async function signIn(db: Db, input: Record<string, unknown>) {
  const user = await checkPassword(db, input.email, input.password)
  return { token: await issue(db, 'app', user.id, 'app', user.isAdmin ? ['order', 'kitchen', 'admin'] : ['order', 'kitchen'], appSession) }
}

/** A link that lets one person choose a new password, once, within a day. A new link replaces the last one. */
export async function resetLink(db: Db, baseUrl: string, email: string) {
  const user = await db.get('SELECT id FROM users WHERE email = ?', email.trim().toLowerCase())
  if (!user) throw new ActionError('No account with that email.', 404)
  await db.run("DELETE FROM tokens WHERE userId = ? AND kind = 'reset'", user.id)
  return `${baseUrl}/reset/${await issue(db, 'reset', user.id, 'app', [], 86400_000)}`
}

/** Signs out every device and assistant, in case someone else had the old password. */
export async function resetPassword(db: Db, token: string, password: unknown) {
  const stored = await lock(String(password ?? ''))
  await db.atomically(async db => {
    const link = await consume(db, token, 'reset')
    if (!link) throw new ActionError('This link has expired or was already used. Ask us for a new one.', 410)
    await db.run('UPDATE users SET password = ? WHERE id = ?', stored, link.userId)
    await db.run('DELETE FROM tokens WHERE userId = ?', link.userId)
    await db.run('DELETE FROM devices WHERE userId = ?', link.userId)
    await db.run('DELETE FROM signInFailures WHERE email = (SELECT email FROM users WHERE id = ?)', link.userId)
  })
}

/** Orders stay for the kitchen's records, with the buyer's personal details removed. */
export async function deleteAccount(db: Db, input: Record<string, unknown>) {
  const { id } = await checkPassword(db, input.email, input.password)
  await db.atomically(async db => {
    // Held first, so no new order can arrive while the account is closing.
    await db.get('SELECT 1 FROM kitchens WHERE ownerId = ? FOR UPDATE', id)
    await db.get('SELECT 1 FROM users WHERE id = ? FOR UPDATE', id)
    const open = await db.get(`SELECT 1 FROM orders JOIN kitchens ON kitchens.id = orders.kitchenId
      WHERE (buyerId = ? OR ownerId = ?) AND orders.status IN ('placed', 'accepted', 'cooking', 'ready', 'out_for_delivery')`, id, id)
    if (open) throw new ActionError('Finish or cancel your open orders first.', 409)
    await db.run('DELETE FROM tokens WHERE userId = ?', id)
    await db.run('DELETE FROM devices WHERE userId = ?', id)
    await db.run('DELETE FROM follows WHERE userId = ? OR kitchenId IN (SELECT id FROM kitchens WHERE ownerId = ?)', id, id)
    await db.run('DELETE FROM notifications WHERE userId = ?', id)
    await db.run('DELETE FROM drafts WHERE userId = ?', id)
    // Inside the transaction, so if a photo cannot be removed the account stays and the person can try again.
    for (const { photoId } of await db.all(`SELECT photoId FROM kitchens WHERE ownerId = ? AND photoId IS NOT NULL
      UNION SELECT d.photoId FROM dishes d JOIN kitchens k ON k.id = d.kitchenId WHERE k.ownerId = ? AND d.photoId IS NOT NULL`, id, id)) await removePhoto(photoId)
    await db.run('UPDATE dishes SET photoId = NULL WHERE kitchenId IN (SELECT id FROM kitchens WHERE ownerId = ?)', id)
    await db.run('UPDATE orders SET deliveryAddress = NULL, note = NULL, allergyNote = NULL WHERE buyerId = ?', id)
    await db.run(`UPDATE kitchens SET status = 'suspended', photoId = NULL, name = 'Closed kitchen', about = '', address = '', postcode = '', lat = 0, lng = 0,
      registrationRef = NULL, hygieneCertificateRef = NULL, insuranceRef = NULL, registeredName = '', foodId = NULL, foodRating = NULL WHERE ownerId = ?`, id)
    await db.run('DELETE FROM documents WHERE kitchenId IN (SELECT id FROM kitchens WHERE ownerId = ?)', id)
    await db.run("UPDATE users SET email = ?, name = 'Deleted user', password = ? WHERE id = ?", `deleted-${id}`, `none:${'0'.repeat(128)}`, id)
  })
  return { deleted: true }
}

export const challengeFor = hash
