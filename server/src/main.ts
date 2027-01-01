import { cancelUnanswered } from './actions.ts'
import { createApp } from './app.ts'
import { runBilling } from './billing.ts'
import { runChecks } from './checks.ts'
import { openDb } from './db.ts'
import { seedDemo } from './demo.ts'
import { resendEmail } from './email.ts'
import { configuredPush, sendAlerts } from './push.ts'
import { sweepPrivateData } from './retention.ts'
import { stripePayments } from './stripe.ts'

const port = Number(process.env.PORT ?? 8420)
const baseUrl = (process.env.NEARMADE_BASE_URL ?? `http://localhost:${port}`).replace(/\/$/, '')
if (process.env.NODE_ENV === 'production') {
  if (new URL(baseUrl).protocol !== 'https:') throw new Error('Set NEARMADE_BASE_URL to the public HTTPS address in production.')
  if (process.env.NEARMADE_DEMO) throw new Error('Do not run NEARMADE_DEMO in production. Demo passwords are public.')
}
const { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_CONNECT_WEBHOOK_SECRET } = process.env
if (STRIPE_SECRET_KEY && !(STRIPE_WEBHOOK_SECRET && STRIPE_CONNECT_WEBHOOK_SECRET)) throw new Error('Set STRIPE_WEBHOOK_SECRET and STRIPE_CONNECT_WEBHOOK_SECRET, or paid orders would never reach the kitchen.')
// Without Stripe the payment page takes no money, so a public launch must have it.
if (process.env.NODE_ENV === 'production' && !STRIPE_SECRET_KEY) throw new Error('Set STRIPE_SECRET_KEY. Do not run test payments in production.')
const payments = STRIPE_SECRET_KEY ? stripePayments(STRIPE_SECRET_KEY, [STRIPE_WEBHOOK_SECRET!, STRIPE_CONNECT_WEBHOOK_SECRET!]) : undefined

// Set even if empty, so a mistake lets nobody in instead of everybody.
const trial = process.env.NEARMADE_TRIAL?.split(',').map(email => email.trim().toLowerCase()).filter(Boolean)
if (trial && (STRIPE_SECRET_KEY || process.env.NEARMADE_DEMO)) throw new Error('NEARMADE_TRIAL cannot run with Stripe or demo data. A trial takes no money, and demo passwords are public.')

const push = configuredPush(process.env)

const { EMAIL_API_KEY, EMAIL_FROM } = process.env
if (EMAIL_API_KEY && !EMAIL_FROM) throw new Error('Set EMAIL_FROM, such as "Nearmade <hello@your-domain>".')
const sendEmail = EMAIL_API_KEY ? resendEmail(EMAIL_API_KEY, EMAIL_FROM!) : undefined

if (process.env.NODE_ENV === 'production') {
  if (!sendEmail) throw new Error('Configure email verification before accepting customers.')
  if (Buffer.from(process.env.MFA_KEY ?? '', 'base64').length !== 32) throw new Error('Set MFA_KEY to a persistent base64-encoded 32-byte secret.')
  const days = Number(process.env.PRIVATE_ORDER_DAYS)
  if (!Number.isSafeInteger(days) || days < 1 || days > 3650) throw new Error('Set an approved PRIVATE_ORDER_DAYS retention period.')
  if (!process.env.NEARMADE_OPERATOR || !process.env.NEARMADE_POLICY_VERSION || !/^[\w.+-]+@[\w.-]+$/.test(process.env.NEARMADE_SUPPORT_EMAIL ?? '')) {
    throw new Error('Configure the operator, support address and reviewed policy version before launch.')
  }
}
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
const daily = async () => {
  await sweepPrivateData(db).catch(error => console.error('Private data cleanup failed:', error))
  setTimeout(daily, 24 * 60 * 60_000)
}
void daily()
const alerts = async () => {
  const sent = await sendAlerts(server.context()).catch(error => { console.error('Alerts were not sent:', error); return false })
  setTimeout(alerts, sent ? 5000 : 60_000)
}
if (push) void alerts()
server.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`Nearmade: ${baseUrl}`))
