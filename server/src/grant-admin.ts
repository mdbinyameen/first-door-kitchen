import { openDb } from './db.ts'

const email = process.argv[2]?.toLowerCase()
const changed = openDb(process.env.FDK_DB ?? 'fdk.db').prepare('UPDATE users SET isAdmin = 1 WHERE email = ?').run(email ?? '')
console.log(changed.changes ? `${email} is now staff. They must sign in again.` : 'No account with that email.')
