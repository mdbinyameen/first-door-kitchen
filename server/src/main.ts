import { cancelUnanswered } from './actions.ts'
import { createApp } from './app.ts'
import { runBilling } from './billing.ts'
import { runChecks } from './checks.ts'
import { openDb } from './db.ts'
import { seedDemo } from './demo.ts'
import { resendEmail } from './email.ts'
import { firebasePush, sendAlerts } from './push.ts'
import { stripePayments } from './stripe.ts'

const port = Number(process.env.PORT ?? 8420)
const baseUrl = (process.env.NEARMADE_BASE_URL ?? `http://localhost:${port}`).replace(/\/$/, '')
const { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_CONNECT_WEBHOOK_SECRET } = process.env
if (STRIPE_SECRET_KEY && !(STRIPE_WEBHOOK_SECRET && STRIPE_CONNECT_WEBHOOK_SECRET)) throw new Error('Set STRIPE_WEBHOOK_SECRET and STRIPE_CONNECT_WEBHOOK_SECRET, or paid orders would never reach the kitchen.')
// Without Stripe the payment page takes no money, so a public launch must have it.
if (process.env.NODE_ENV === 'production' && !STRIPE_SECRET_KEY) throw new Error('Set STRIPE_SECRET_KEY. Do not run test payments in production.')
const payments = STRIPE_SECRET_KEY ? stripePayments(STRIPE_SECRET_KEY, [STRIPE_WEBHOOK_SECRET!, STRIPE_CONNECT_WEBHOOK_SECRET!]) : undefined

// Set even if empty, so a mistake lets nobody in instead of everybody.
const trial = process.env.NEARMADE_TRIAL?.split(',').map(email => email.trim().toLowerCase()).filter(Boolean)
if (trial && (STRIPE_SECRET_KEY || process.env.NEARMADE_DEMO)) throw new Error('NEARMADE_TRIAL cannot run with Stripe or demo data. A trial takes no money, and demo passwords are public.')

const push = process.env.FIREBASE_SERVICE_ACCOUNT ? firebasePush(process.env.FIREBASE_SERVICE_ACCOUNT) : undefined

const { EMAIL_API_KEY, EMAIL_FROM } = process.env
if (EMAIL_API_KEY && !EMAIL_FROM) throw new Error('Set EMAIL_FROM, such as "Nearmade <hello@your-domain>".')
const sendEmail = EMAIL_API_KEY ? resendEmail(EMAIL_API_KEY, EMAIL_FROM!) : undefined

const db = await openDb()
if (process.env.NEARMADE_DEMO) await seedDemo(db, baseUrl)
const server = createApp({ db, baseUrl, payments, trial, push, sendEmail })
const everyMinute = async () => {
  await cancelUnanswered(server.context()).catch(error => console.error('Unanswered orders were not checked:', error))
  await runChecks(server.context()).catch(error => console.error('Kitchens were not checked:', error))
  if (payments) await runBilling(server.context())
  setTimeout(everyMinute, 60_000)
}
void everyMinute()
const alerts = async () => {
  const sent = await sendAlerts(server.context()).catch(error => { console.error('Alerts were not sent:', error); return false })
  setTimeout(alerts, sent ? 5000 : 60_000)
}
if (push) void alerts()
server.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`Nearmade: ${baseUrl}`))
