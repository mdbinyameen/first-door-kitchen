import sharp from 'sharp'
import { openDb } from '../src/db.ts'
import { seedDemo } from '../src/demo.ts'
import { savePhoto } from '../src/photo.ts'

const db = await openDb()
await seedDemo(db, 'http://localhost')
const picture = await sharp({ create: { width: 900, height: 700, channels: 3, background: 'teal' } }).jpeg().toBuffer()
await db.run('UPDATE kitchens SET photoId = ?', await savePhoto(picture.toString('base64')))
await db.close()
