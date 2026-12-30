import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { nextVersion } from './next-version.ts'
import { play } from './play.ts'

test('version rises with the kind of change', () => {
  assert.equal(nextVersion(undefined, ['feat: start']), '0.1.0')
  assert.equal(nextVersion('v0.1.9', ['fix: typo', 'chore: tidy']), '0.1.10')
  assert.equal(nextVersion('v0.1.9', ['fix: typo', 'feat(menu): photos']), '0.2.0')
})

test('upload and promote commit one edit, and a failure commits nothing', async () => {
  const calls: string[] = []
  let sent: any
  let failTracks = false
  const google = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c)
    const path = req.url!.split('/edits')[1] ?? req.url!
    calls.push(`${req.method} ${path}`)
    if (req.method === 'PUT') sent = JSON.parse(Buffer.concat(chunks).toString())
    if (failTracks && path.includes('tracks')) return res.writeHead(403).end('{}')
    res.end(JSON.stringify(path === '/token' ? { access_token: 't' } : path.includes('bundles') ? { versionCode: 1002 }
      : req.method === 'GET' ? { releases: [{ status: 'completed', versionCodes: ['7'] }, { status: 'draft', versionCodes: ['1002'] }] } : { id: 'e1' }))
  }).listen(0, '127.0.0.1')
  await once(google, 'listening')
  const host = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
  const account = { client_email: 'a@b', token_uri: `${host}/token`, private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string }
  try {
    await play(['upload', import.meta.filename, 'internal'], account, host)
    assert.deepEqual(sent, { track: 'internal', releases: [{ versionCodes: ['1002'], status: 'draft' }] })
    assert.equal(calls.at(-1), 'POST /e1:commit')
    await play(['promote', 'internal', 'production'], account, host)
    assert.deepEqual([sent.track, sent.releases[0].versionCodes, sent.releases[0].status], ['production', ['1002'], 'completed'])
    failTracks = true; calls.length = 0
    await assert.rejects(play(['upload', import.meta.filename, 'internal'], account, host), /403/)
    assert.ok(!calls.some(c => c.includes('commit')))
  } finally { google.close() }
})
