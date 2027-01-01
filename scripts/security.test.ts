import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

test('tracked configuration and source contain no private keys or recognised provider secrets', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const paths = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  const problems: string[] = []
  for (const path of paths) {
    if (/(^|\/)(\.env|google-services\.json)$|\.(p8|p12|jks|keystore)$/.test(path)) { problems.push(path); continue }
    if (/\.(png|jar|ttf|webp)$/.test(path)) continue
    const source = readFileSync(root + path, 'utf8')
    if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:sk_live_|rk_live_|whsec_|ghp_|github_pat_|sk-ant-)[\w-]{20,}/.test(source)) problems.push(path)
  }
  assert.deepEqual(problems, [], 'Check these paths for secrets. Rotate any exposed credentials.')
})
