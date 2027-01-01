import { verifyCode, enable, startSetup, revokeOthers } from './mfa.ts'
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { ActionError, type Scope, type User } from './actions.ts'
import type { Db } from './db.ts'
import type { SendEmail } from './email.ts'
import { removePhoto } from './photo.ts'

const derive = promisify(scrypt) as (password: string, salt: string, length: number) => Promise<Buffer>
const hash = (value: string) => createHash('sha256').update(value).digest('base64url')
const appSession = 90 * 86400_000
export const accessLife = 3600_000

export type Kind = 'app' | 'access' | 'refresh' | 'code' | 'reset' | 'confirm'
type TokenRow = { userId: string; kind: Kind; clientId: string; scopes: string; expiresAt: number; redirectUri: string | null; challenge: string | null }

export async function issue(db: Db, kind: Kind, userId: string, clientId: string, scopes: Scope[], life: number, code?: { redirectUri: string; challenge: string }) {
  const token = randomBytes(32).toString('base64url')
  await db.run('DELETE FROM tokens WHERE expiresAt < ?', Date.now())
  await db.run('INSERT INTO tokens (hash, userId, kind, clientId, scopes, expiresAt, redirectUri, challenge) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    hash(token), userId, kind, clientId, scopes.join(' '), Date.now() + life, code?.redirectUri ?? null, code?.challenge ?? null)
  return token
}

/** Codes, refresh tokens and emailed links work once, so they are deleted as they are read. */
export function consume(db: Db, token: string, kind: 'code' | 'refresh' | 'reset' | 'confirm') {
  return db.get('DELETE FROM tokens WHERE hash = ? AND kind = ? AND expiresAt > ? RETURNING *', hash(token), kind, Date.now()) as Promise<TokenRow | undefined>
}

export async function userFor(db: Db, header: string | undefined) {
  const token = header?.match(/^Bearer (.+)$/i)?.[1]
  if (!token) return undefined
  const row = await db.get(`SELECT users.id, users.name, users.isAdmin, users.mfaSecret IS NOT NULL enrolled, tokens.scopes, tokens.kind FROM tokens JOIN users ON users.id = tokens.userId
    WHERE hash = ? AND kind IN ('app', 'access') AND expiresAt > ?`, hash(token), Date.now()) as { id: string; name: string; isAdmin: number; enrolled: boolean; scopes: string; kind: Kind } | undefined
  if (!row) throw new ActionError('Your sign-in has expired. Sign in again.', 401)
  return { id: row.id, name: row.name, scopes: row.scopes.split(' ').filter(s => s !== 'admin' || (row.isAdmin && (row.enrolled || process.env.NODE_ENV !== 'production'))) as Scope[], kind: row.kind } satisfies User & { kind: Kind }
}

export async function checkPassword(db: Db, emailInput: unknown, password: unknown, otp?: unknown) {
  const email = String(emailInput ?? '').trim().toLowerCase().slice(0, 200)
  const now = Date.now(), until = now + 15 * 60_000
  // Counted before the password is checked, so many guesses at once cannot slip past the limit.
  const tried = await db.get(`INSERT INTO signInFailures AS f VALUES (?, 1, ?) ON CONFLICT (email) DO UPDATE SET
    count = CASE WHEN f.until < ? THEN 1 ELSE f.count + 1 END,
    until = CASE WHEN f.until < ? OR f.count < 8 THEN excluded.until ELSE f.until END RETURNING count`, email, until, now, now)
  if (tried!.count > 8) throw new ActionError('Too many attempts. Wait 15 minutes.', 429)
  const user = await db.get('SELECT * FROM users WHERE email = ?', email) as { id: string; password: string; isAdmin: number; mfaSecret: string | null } | undefined
  const [salt, key] = (user?.password ?? `none:${'0'.repeat(128)}`).split(':')
  const matches = timingSafeEqual(await derive(String(password ?? '').slice(0, 200), salt, 64), Buffer.from(key, 'hex'))
  if (!user || !matches) throw new ActionError('Email or password is wrong.', 401)
  if (user.mfaSecret) await verifyCode(db, user.id, user.mfaSecret, otp)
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
  const user = await checkPassword(db, input.email, input.password, input.otp)
  return { token: await issue(db, 'app', user.id, 'app', user.isAdmin && (user.mfaSecret || process.env.NODE_ENV !== 'production') ? ['order', 'kitchen', 'admin'] : ['order', 'kitchen'], appSession) }
}

const linkLife = 86400_000
/** A link that works once, within a day. A new link replaces the last one. */
async function newLink(db: Db, baseUrl: string, kind: 'reset' | 'confirm', userId: string, from: 'app' | 'email') {
  await db.run('DELETE FROM tokens WHERE userId = ? AND kind = ?', userId, kind)
  return `${baseUrl}/${kind}/${await issue(db, kind, userId, from, [], linkLife)}`
}

/** For staff: a link that lets one person choose a new password. */
export async function resetLink(db: Db, baseUrl: string, email: string) {
  const user = await db.get('SELECT id FROM users WHERE email = ?', email.trim().toLowerCase())
  if (!user) throw new ActionError('No account with that email.', 404)
  return newLink(db, baseUrl, 'reset', user.id, 'app')
}

const emails = {
  reset: { subject: 'Choose a new Nearmade password', text: (link: string) => `Open this link to choose a new password. It works once, within a day.\n\n${link}\n\nIf you did not ask for this, ignore this email. Your password stays the same.` },
  confirm: { subject: 'Confirm your email for Nearmade', text: (link: string) => `Open this link to confirm your email. It works once, within a day.\n\n${link}\n\nIf you did not create a Nearmade account, ignore this email.` },
}
/** At most one of each kind every 5 minutes, so nobody can flood an inbox. */
async function emailLink(db: Db, baseUrl: string, send: SendEmail, kind: 'reset' | 'confirm', user: { id: string; email: string }) {
  if (await db.get("SELECT 1 FROM tokens WHERE userId = ? AND kind = ? AND clientId = 'email' AND expiresAt > ?", user.id, kind, Date.now() + linkLife - 5 * 60_000)) return
  const link = await newLink(db, baseUrl, kind, user.id, 'email')
  try { await send(user.email, emails[kind].subject, emails[kind].text(link)) } catch (error) {
    // Without this, the person would wait 5 minutes for an email that never left.
    await db.run('DELETE FROM tokens WHERE userId = ? AND kind = ?', user.id, kind)
    throw error
  }
}

/** Sends a link if the account exists. The caller must answer the same either way, so nobody can test who has an account. */
export async function forgotPassword(db: Db, baseUrl: string, send: SendEmail, email: unknown) {
  const user = await db.get('SELECT id, email FROM users WHERE email = ?', String(email ?? '').trim().toLowerCase()) as { id: string; email: string } | undefined
  if (user) await emailLink(db, baseUrl, send, 'reset', user)
}

/** Stops here until the person has opened the link we emailed, and sends it again if needed. */
export async function requireConfirmedEmail(db: Db, baseUrl: string, send: SendEmail, userId: string) {
  const user = await db.get('SELECT id, email, emailConfirmedAt FROM users WHERE id = ?', userId) as { id: string; email: string; emailConfirmedAt: number | null }
  if (user.emailConfirmedAt) return
  try { await emailLink(db, baseUrl, send, 'confirm', user) } catch (error) {
    console.error('A confirmation email was not sent:', error)
    throw new ActionError("Confirm your email first. We couldn't send the link just now. Try again in a minute.", 503)
  }
  throw new ActionError(`Confirm your email first. Open the link we sent to ${user.email}, then try again.`, 403)
}

export async function confirmEmail(db: Db, token: string) {
  const link = await consume(db, token, 'confirm')
  if (!link) throw new ActionError('This link has expired or was already used. Try again in the app to get a new one.', 410)
  await db.run('UPDATE users SET emailConfirmedAt = ? WHERE id = ?', Date.now(), link.userId)
}

/** Signs out every device and assistant, in case someone else had the old password. */
export async function resetPassword(db: Db, token: string, password: unknown) {
  const stored = await lock(String(password ?? ''))
  await db.atomically(async db => {
    const link = await consume(db, token, 'reset')
    if (!link) throw new ActionError('This link has expired or was already used. Ask us for a new one.', 410)
    await db.run('UPDATE users SET password = ? WHERE id = ?', stored, link.userId)
    // Opening a link we emailed also proves the address. A link made by staff does not.
    if (link.clientId === 'email') await db.run('UPDATE users SET emailConfirmedAt = ? WHERE id = ?', Date.now(), link.userId)
    await db.run('DELETE FROM mfaSetup WHERE userId = ?', link.userId)
    await db.run('DELETE FROM tokens WHERE userId = ?', link.userId)
    await db.run('DELETE FROM devices WHERE userId = ?', link.userId)
    await db.run('DELETE FROM signInFailures WHERE email = (SELECT email FROM users WHERE id = ?)', link.userId)
  })
}

/** Orders stay for the kitchen's records, with the buyer's personal details removed. */
export async function deleteAccount(db: Db, input: Record<string, unknown>) {
  const { id } = await checkPassword(db, input.email, input.password, input.otp)
  await db.atomically(async db => {
    // Held first, so no new order can arrive while the account is closing.
    await db.get('SELECT 1 FROM kitchens WHERE ownerId = ? FOR UPDATE', id)
    await db.get('SELECT 1 FROM users WHERE id = ? FOR UPDATE', id)
    const open = await db.get(`SELECT 1 FROM orders JOIN kitchens ON kitchens.id = orders.kitchenId
      WHERE (buyerId = ? OR ownerId = ?) AND orders.status IN ('placed', 'accepted', 'cooking', 'ready', 'out_for_delivery')`, id, id)
    if (open) throw new ActionError('Finish or cancel your open orders first.', 409)
    await db.run('DELETE FROM mfaSetup WHERE userId = ?', id)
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
    await db.run("UPDATE users SET mfaSecret = NULL, mfaStep = NULL, email = ?, name = 'Deleted user', password = ? WHERE id = ?", `deleted-${id}`, `none:${'0'.repeat(128)}`, id)
  })
  return { deleted: true }
}

export const challengeFor = hash

export async function accountAction(db: Db, header: string | undefined, path: string, body: Record<string, unknown>) {
  const user = await userFor(db, header)
  if (user?.kind !== 'app') throw new ActionError('Sign in using the app.', 401)
  const current = hash(header!.replace(/^Bearer +/i, ''))
  if (path === '/auth/sign-out' || path === '/api/revoke_sessions') {
    return db.atomically(async tx => {
      if (path === '/api/revoke_sessions') {
        await tx.run('DELETE FROM tokens WHERE userId = ?', user.id)
        await tx.run('DELETE FROM devices WHERE userId = ?', user.id)
        await tx.run('DELETE FROM mfaSetup WHERE userId = ?', user.id)
      } else {
        await tx.run('DELETE FROM tokens WHERE hash = ?', current)
        await tx.run('DELETE FROM devices WHERE userId = ? AND token = ?', user.id, String(body.device ?? ''))
      }
      return { signedOut: true }
    })
  }
  if (path === '/auth/enable-mfa') return enable(db, user.id, body.otp, current)
  const row = await db.get('SELECT email FROM users WHERE id = ?', user.id)
  const account = await checkPassword(db, row!.email, body.password, body.otp)
  if (account.id !== user.id) throw new ActionError('Sign in again.', 401)
  if (path === '/auth/setup-mfa' && !account.mfaSecret) return startSetup(db, user.id)
  if (path === '/auth/disable-mfa' && account.mfaSecret) {
    if (account.isAdmin && process.env.NODE_ENV === 'production') throw new ActionError('Staff must keep their authenticator enabled.')
    return db.atomically(async tx => {
      await tx.run('UPDATE users SET mfaSecret = NULL, mfaStep = NULL WHERE id = ?', user.id)
      await tx.run('DELETE FROM mfaSetup WHERE userId = ?', user.id)
      await revokeOthers(tx, user.id, current)
      return { enabled: false }
    })
  }
  throw new ActionError('Check your authenticator settings.')
}
