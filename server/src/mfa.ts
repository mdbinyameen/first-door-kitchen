import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { TOTP, Secret } from 'otpauth'
import { ActionError } from './actions.ts'
import type { Db } from './db.ts'

// Keep this key outside PostgreSQL. Only disposable tests can use an ephemeral key.
const localKey = randomBytes(32)
function key() {
  const configured = process.env.MFA_KEY
  if (!configured && process.env.NODE_TEST_CONTEXT && process.env.NODE_ENV !== 'production') return localKey
  if (!configured || Buffer.from(configured, 'base64').length !== 32) throw new ActionError('Authenticator setup is unavailable. Contact support.', 503)
  return Buffer.from(configured, 'base64')
}
function seal(id: string, secret: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), iv)
  cipher.setAAD(Buffer.from(id))
  const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
}
function stepFor(id: string, sealed: string, otp: unknown) {
  if (typeof otp !== 'string' || !/^\d{6}$/.test(otp)) return null
  const data = Buffer.from(sealed, 'base64')
  const cipher = createDecipheriv('aes-256-gcm', key(), data.subarray(0, 12))
  cipher.setAAD(Buffer.from(id))
  cipher.setAuthTag(data.subarray(12, 28))
  const secret = Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString()
  const timestamp = Date.now()
  const delta = new TOTP({ secret }).validate({ token: otp, timestamp, window: 1 })
  return delta === null ? null : Math.floor(timestamp / 30000) + delta
}
const challenge = () => new ActionError('Enter a fresh six-digit code from your authenticator.', 401)

export async function verifyCode(db: Db, id: string, sealed: string, otp: unknown) {
  const step = stepFor(id, sealed, otp)
  if (step === null || !await db.run(`UPDATE users SET mfaStep = ? WHERE id = ? AND mfaSecret = ?
      AND (mfaStep IS NULL OR mfaStep < ?)`, step, id, sealed, step)) throw challenge()
}
export async function startSetup(db: Db, id: string) {
  const secret = new Secret({ size: 20 }).base32
  await db.run(`INSERT INTO mfaSetup (userId, secret, expiresAt) VALUES (?, ?, ?)
    ON CONFLICT (userId) DO UPDATE SET secret = excluded.secret, expiresAt = excluded.expiresAt, attempts = 0`,
    id, seal(id, secret), Date.now() + 600_000)
  return { secret }
}
export async function enable(db: Db, id: string, otp: unknown, current: string) {
  const row = await db.get(`UPDATE mfaSetup SET attempts = attempts + 1 WHERE userId = ? AND expiresAt > ?
    AND attempts < 6 RETURNING secret`, id, Date.now())
  if (!row) throw new ActionError('Restart authenticator setup.')
  const step = stepFor(id, row.secret, otp)
  if (step === null) throw challenge()
  return db.atomically(async tx => {
    const setup = await tx.run('DELETE FROM mfaSetup WHERE userId = ? AND secret = ?', id, row.secret)
    if (!setup || !await tx.run('UPDATE users SET mfaSecret = ?, mfaStep = ? WHERE id = ? AND mfaSecret IS NULL', row.secret, step, id)) throw challenge()
    await revokeOthers(tx, id, current)
    return { enabled: true }
  })
}
export async function revokeOthers(db: Db, id: string, current: string) {
  await db.run('DELETE FROM tokens WHERE userId = ? AND hash <> ?', id, current)
  await db.run('DELETE FROM devices WHERE userId = ?', id)
}
