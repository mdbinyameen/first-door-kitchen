import { createSign } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const packageName = 'com.firstdoorkitchen.app'
type Release = { name?: string; versionCodes?: string[]; status: string; releaseNotes?: unknown }

async function request(url: string, token: string, method = 'GET', body?: unknown) {
  const file = body instanceof Uint8Array
  const response = await fetch(url, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': file ? 'application/octet-stream' : 'application/json' },
    body: body === undefined ? undefined : file ? body as Uint8Array<ArrayBuffer> : JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`Google Play refused ${method} ${new URL(url).pathname}: ${response.status} ${await response.text()}`)
  return response.json() as Promise<any>
}

async function signIn(account: { client_email: string; private_key: string; token_uri: string }) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iss: account.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: account.token_uri, iat: now, exp: now + 600 })}`
  const assertion = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(account.private_key, 'base64url')}`
  const response = await fetch(account.token_uri, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) })
  if (!response.ok) throw new Error(`Google sign-in failed: ${response.status}`)
  return (await response.json() as { access_token: string }).access_token
}

export async function play(args: string[], account: Parameters<typeof signIn>[0], host = 'https://androidpublisher.googleapis.com') {
  const [command, first, second, status = 'draft'] = args
  if (!(command === 'upload' || command === 'promote') || !first || !second) throw new Error('Use: play.ts upload <file.aab> <track> [status], or: play.ts promote <from> <to>')
  const token = await signIn(account)
  const app = `/androidpublisher/v3/applications/${packageName}/edits`
  const { id } = await request(host + app, token, 'POST', {})
  const edit = `${host}${app}/${id}`
  let release: Release
  if (command === 'upload') {
    const { versionCode } = await request(`${host}/upload${app}/${id}/bundles?uploadType=media`, token, 'POST', new Uint8Array(await readFile(first)))
    release = { versionCodes: [String(versionCode)], status }
  } else {
    const { releases = [] } = await request(`${edit}/tracks/${first}`, token) as { releases?: Release[] }
    const newest = releases.filter(r => r.versionCodes?.length).sort((a, b) => Math.max(...b.versionCodes!.map(Number)) - Math.max(...a.versionCodes!.map(Number)))[0]
    if (!newest) throw new Error(`There is no release on ${first}.`)
    release = { name: newest.name, versionCodes: newest.versionCodes, releaseNotes: newest.releaseNotes, status: 'completed' }
  }
  await request(`${edit}/tracks/${second}`, token, 'PUT', { track: second, releases: [release] })
  // Nothing changes on Play until this commit, so a failure above leaves it untouched.
  await request(`${edit}:commit`, token, 'POST')
  return `Version code ${release.versionCodes} is on ${second} (${release.status}).`
}

if (import.meta.main) {
  if (!process.env.PLAY_SERVICE_ACCOUNT_JSON) throw new Error('Set PLAY_SERVICE_ACCOUNT_JSON.')
  console.log(await play(process.argv.slice(2), JSON.parse(process.env.PLAY_SERVICE_ACCOUNT_JSON)))
}
