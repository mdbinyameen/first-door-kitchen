import { openDb } from './db.ts'

const email = process.argv[2]?.toLowerCase()
const db = await openDb()
const changed = await db.run('UPDATE users SET isAdmin = 1 WHERE email = ?', email ?? '')
console.log(changed ? `${email} is now staff. They must sign in again.` : 'No account with that email.')
await db.close()
