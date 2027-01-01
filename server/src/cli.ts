#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { actions } from './actions.ts'
import './billing.ts'
import './checks.ts'
import './dishes.ts'
import './money.ts'
import './offers.ts'
import './pantry.ts'

const server = (process.env.NEARMADE_URL ?? 'http://localhost:8420').replace(/\/$/, '')
const tokenFile = join(homedir(), '.config', 'nearmade', 'token.json')
const [command, ...rest] = process.argv.slice(2)

function savedToken() {
  if (process.env.NEARMADE_TOKEN) return process.env.NEARMADE_TOKEN
  // A token is only sent to the server that issued it.
  try { const saved = JSON.parse(readFileSync(tokenFile, 'utf8')); return saved.server === server ? saved.token as string : undefined } catch { return undefined }
}
async function call(path: string, body: unknown) {
  const token = savedToken()
  const response = await fetch(server + path, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token && path.startsWith('/api/') && { authorization: `Bearer ${token}` }) },
  })
  const result = await response.json() as Record<string, unknown>
  if (!response.ok) throw new Error(String(result.error))
  return result
}

try {
  if (!command || command === 'help') {
    console.log(`nearmade <action> [JSON]     for example: nearmade search_kitchens '{"postcode":"E17 7JN"}'
nearmade sign-in             or: nearmade sign-up. Set NEARMADE_EMAIL, NEARMADE_PASSWORD and NEARMADE_NAME to skip the questions.
nearmade schema <action>     show the JSON an action takes
Server: ${server} (change with NEARMADE_URL)\n`)
    for (const a of actions) console.log(`${a.name.padEnd(28)}${a.description.split('. ')[0]}`)
  } else if (command === 'sign-in' || command === 'sign-up') {
    const ask = createInterface({ input: process.stdin, output: process.stdout })
    const answer = async (name: string, label: string) => process.env[name] ?? await ask.question(`${label}: `)
    const body = { otp: process.env.NEARMADE_OTP, email: await answer('NEARMADE_EMAIL', 'Email'), password: await answer('NEARMADE_PASSWORD', 'Password (shown as you type)'),
      ...(command === 'sign-up' && { name: await answer('NEARMADE_NAME', 'Name') }) }
    ask.close()
    const { token } = await call(`/auth/${command}`, body)
    mkdirSync(dirname(tokenFile), { recursive: true })
    writeFileSync(tokenFile, JSON.stringify({ server, token }), { mode: 0o600 })
    console.log('Signed in.')
  } else if (command === 'schema') {
    const z = await import('zod/v4')
    const found = actions.find(a => a.name === rest[0])
    if (!found) throw new Error(`Unknown action: ${rest[0]}`)
    console.log(JSON.stringify(z.toJSONSchema(found.input, { io: 'input' }), null, 2))
  } else {
    console.log(JSON.stringify(await call(`/api/${encodeURIComponent(command)}`, JSON.parse(rest[0] ?? '{}')), null, 2))
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
