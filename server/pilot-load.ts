// Local smoke test only. Never use a live database or the deployed app.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { type AddressInfo } from 'node:net'
import { createApp } from './src/app.ts'
import { openDb } from './src/db.ts'
import { seedDemo } from './src/demo.ts'

const local = 'postgres://fdk:fdk@127.0.0.1:5433/'
const name = 'nearmade_bench_' + process.pid
const admin = await openDb(local + 'fdk')
await admin.run('CREATE DATABASE ' + name)
try {
  const db = await openDb(local + name)
  const server = createApp({ db, baseUrl: 'http://localhost' })
  try {
    await seedDemo(db, 'http://localhost')
    await db.run(`INSERT INTO users (id, email, name, password)
      SELECT 'sample-' || n, n || '@example.invalid', 'Synthetic', 'disabled' FROM generate_series(1,99996) n`)
    assert.equal((await db.get('SELECT count(*) total FROM users'))!.total, 100000)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/search_kitchens'
    const times: number[] = []
    const started = performance.now()
    await Promise.all(Array.from({ length: 20 }, async () => {
      for (let i = 0; i < 25; i++) {
        const start = performance.now()
        const result = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ lat: 51.58, lng: -0.02, query: i % 2 ? 'cake' : '' }) })
        assert.equal(result.status, 200)
        assert.ok((await result.json() as { kitchens: unknown[] }).kitchens.length > 0)
        times.push(performance.now() - start)
      }
    }))
    times.sort((a, b) => a - b)
    console.log('100,000 accounts, 3 kitchens, 20 clients, 500 local searches', {
      requestsPerSecond: Math.round(times.length * 1000 / (performance.now() - started)),
      p95Ms: Math.round(times[474]), p99Ms: Math.round(times[494]),
    })
  } finally { server.closeAllConnections(); server.close(); await db.close() }
} finally { await admin.run('DROP DATABASE ' + name); await admin.close() }
