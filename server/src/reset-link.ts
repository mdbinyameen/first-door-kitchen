import { resetLink } from './auth.ts'
import { openDb } from './db.ts'

const db = await openDb()
const baseUrl = (process.env.NEARMADE_BASE_URL ?? `http://localhost:${process.env.PORT ?? 8420}`).replace(/\/$/, '')
console.log(await resetLink(db, baseUrl, process.argv[2] ?? '').catch(error => { process.exitCode = 1; return error.message }))
await db.close()
