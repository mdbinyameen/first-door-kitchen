import { createPrivateKey, sign } from 'node:crypto'
import { connect, type ClientHttp2Session } from 'node:http2'
import type { Push } from './push.ts'

type Request = (origin: string, headers: Record<string, string>, body: string) => Promise<{ status: number; reason?: string }>

// Reuse the HTTP/2 session across alerts. A dropped connection will be replaced on the next send.
function appleTransport(): Request {
  let session: ClientHttp2Session | undefined
  return (origin, headers, body) => new Promise((resolve, reject) => {
    if (!session || session.closed || session.destroyed) {
      const client = connect(origin)
      client.on('error', () => client.destroy())
      client.on('goaway', () => client.close())
      client.setTimeout(60_000, () => client.close())
      session = client
    }
    const stream = session.request(headers)
    const timer = setTimeout(() => stream.destroy(new Error('APNs timed out')), 10_000)
    let status = 0, data = ''
    stream.on('response', headers => { status = Number(headers[':status']) })
    stream.setEncoding('utf8')
    stream.on('data', chunk => { data += chunk })
    stream.on('error', reject)
    stream.on('close', () => { clearTimeout(timer); reject(new Error('APNs connection closed')) })
    stream.on('end', () => {
      try { resolve({ status, reason: data ? JSON.parse(data).reason : undefined }) }
      catch { reject(new Error('Invalid APNs response')) }
    })
    stream.end(body)
  })
}

const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

export function applePush(teamId: string, keyId: string, privateKey: string, sandbox: boolean, request = appleTransport()): Push {
  if (!teamId || !keyId || !privateKey) throw new Error('Set APNS_TEAM_ID, APNS_KEY_ID and APNS_PRIVATE_KEY together.')
  const key = createPrivateKey(privateKey)
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('APNS_PRIVATE_KEY must be the Apple .p8 signing key.')
  const origin = sandbox ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com'
  let bearer = '', refresh = 0
  return async device => {
    if (!/^apns:(?:[0-9a-fA-F]{2})+$/.test(device)) return 'gone'
    const now = Math.floor(Date.now() / 1000)
    if (now >= refresh) {
      const claim = `${encoded({ alg: 'ES256', kid: keyId })}.${encoded({ iss: teamId, iat: now })}`
      bearer = `${claim}.${sign('sha256', Buffer.from(claim), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
      refresh = now + 3000
    }
    // iOS may display a queued alert after sign-out. Keep order and staff details inside the app.
    const { status, reason } = await request(origin, {
      ':method': 'POST', ':path': '/3/device/' + device.slice(5), authorization: 'bearer ' + bearer,
      'apns-topic': 'com.nearmade.app', 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-expiration': String(now + 3600),
    }, JSON.stringify({ aps: { alert: { title: 'Nearmade', body: 'Open the app to see your new alert.' }, sound: 'default' } }))
    if (status === 200) return 'sent'
    if (status === 410 || reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic') return 'gone'
    if (status === 413) return 'refused'
    if (reason === 'ExpiredProviderToken') refresh = 0
    throw new Error(`APNs answered ${status}: ${reason ?? 'unknown error'}`)
  }
}
