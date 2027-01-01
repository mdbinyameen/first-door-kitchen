import { sign } from 'node:crypto'
import { applePush } from './apns.ts'
import type { Context } from './actions.ts'

export type Alert = { title: string; body: string }
/** 'gone' means the app was removed or signed out there. 'refused' means trying again would not help. */
export type Push = ((device: string, alert: Alert) => Promise<'sent' | 'gone' | 'refused' | 'unavailable'>) & { only?: 'apple' | 'firebase' }

export function configuredPush(env: NodeJS.ProcessEnv) {
  const { FIREBASE_SERVICE_ACCOUNT, APNS_TEAM_ID, APNS_KEY_ID, APNS_PRIVATE_KEY, APNS_SANDBOX } = env
  const firebase = FIREBASE_SERVICE_ACCOUNT ? firebasePush(FIREBASE_SERVICE_ACCOUNT) : undefined
  const apple = APNS_TEAM_ID || APNS_KEY_ID || APNS_PRIVATE_KEY
    ? applePush(APNS_TEAM_ID ?? '', APNS_KEY_ID ?? '', APNS_PRIVATE_KEY ?? '', APNS_SANDBOX === '1') : undefined
  return routePush(firebase, apple)
}

export function routePush(firebase?: Push, apple?: Push): Push | undefined {
  if (!apple && !firebase) return
  const push: Push = async (device, alert) => {
    const provider = device.startsWith('apns:') ? apple : firebase
    return provider ? provider(device, alert) : 'unavailable'
  }
  if (!apple || !firebase) push.only = apple ? 'apple' : 'firebase'
  return push
}

/** Sends through Firebase, using the key file of a service account. */
export function firebasePush(keyFile: string, request: typeof fetch = fetch): Push {
  const { project_id, client_email, private_key } = JSON.parse(keyFile) as Record<string, string>
  if (!project_id || !client_email || !private_key) throw new Error('FIREBASE_SERVICE_ACCOUNT must be the whole key file.')
  let access: { token: string; until: number } | undefined
  async function accessToken() {
    if (access && access.until > Date.now()) return access.token
    const now = Math.floor(Date.now() / 1000), part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const claim = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`
    const response = await request('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${claim}.${sign('RSA-SHA256', Buffer.from(claim), private_key).toString('base64url')}` }) })
    if (!response.ok) throw new Error(`Firebase sign-in failed with ${response.status}`)
    const { access_token, expires_in } = await response.json() as { access_token: string; expires_in: number }
    access = { token: access_token, until: Date.now() + (expires_in - 300) * 1000 }
    return access_token
  }
  return async (device, alert) => {
    // Data only, so the app decides how to show it, and shows nothing after signing out.
    const response = await request(`https://fcm.googleapis.com/v1/projects/${project_id}/messages:send`, { method: 'POST', signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: { token: device, data: alert, android: { priority: 'high', ttl: '3600s' } } }) })
    if (response.ok) return 'sent'
    if (response.status === 404) return 'gone'
    if (response.status === 400) { console.error('Firebase refused an alert:', await response.text()); return 'refused' }
    if (response.status === 401) access = undefined
    throw new Error(`Firebase answered ${response.status}`)
  }
}

/** Sends messages that have not gone to phones yet. Safe on two servers. Returns false if some must be tried again. */
export async function sendAlerts(c: Context) {
  if (!c.push) return true
  const now = c.now().getTime(), push = c.push
  // Leave recent alerts for the other provider unclaimed, without blocking this provider's queue.
  const eligible = push.only ? `AND (createdAt < ? OR EXISTS (SELECT 1 FROM devices d WHERE d.userId = notifications.userId AND d.token ${push.only === 'apple' ? '' : 'NOT'} LIKE 'apns:%'))` : ''
  const claimed = await c.db.all(`UPDATE notifications SET pushedAt = ? WHERE id IN (SELECT id FROM notifications WHERE pushedAt IS NULL ${eligible} ORDER BY createdAt LIMIT 100 FOR UPDATE SKIP LOCKED)
    RETURNING id, userId, title, body, createdAt`, now, ...(push.only ? [now - 3600_000] : []))
  const done = await Promise.all(claimed.map(async n => {
    if (n.createdAt < now - 3600_000) return true // Too old to be worth a buzz. It stays in the app.
    const devices = await c.db.all('SELECT token FROM devices WHERE userId = ?', n.userId)
    const results = await Promise.all(devices.map(async ({ token }) => {
      const result = await push(token, { title: n.title, body: n.body }).catch(error => { console.error('An alert was not sent:', error) })
      if (result === 'gone') await c.db.run('DELETE FROM devices WHERE token = ? AND userId = ?', token, n.userId)
      return result
    }))
    // Only when no phone got it, so a second phone never buzzes twice.
    if (results.includes('sent') || results.every(r => r === 'gone' || r === 'refused')) return true
    await c.db.run('UPDATE notifications SET pushedAt = NULL WHERE id = ?', n.id)
    return false
  }))
  return done.every(Boolean)
}
