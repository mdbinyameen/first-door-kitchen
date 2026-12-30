import { createApp } from './app.ts'
import { openDb } from './db.ts'
import { seedDemo } from './demo.ts'

const port = Number(process.env.PORT ?? 8420)
const baseUrl = (process.env.FDK_BASE_URL ?? `http://localhost:${port}`).replace(/\/$/, '')
// Payments are a test page that takes no money, so a public launch has to wait for real ones.
if (process.env.NODE_ENV === 'production') throw new Error('Real payments are not connected yet. Do not run this in production.')

const db = openDb(process.env.FDK_DB ?? 'fdk.db')
if (process.env.FDK_DEMO) await seedDemo(db, baseUrl)
createApp({ db, baseUrl }).listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`First Door Kitchen: ${baseUrl}`))
