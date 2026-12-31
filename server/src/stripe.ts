import Stripe from 'stripe'

/** A payment event we act on. Everything else Stripe sends is ignored. */
export type PaymentEvent =
  | { kind: 'orderPaid'; account: string; orderId: string; checkoutId: string; paymentId: string }
  | { kind: 'cardSaved'; kitchenId: string; cardId: string }
  | { kind: 'commissionPaid'; kitchenId: string; pence: number; paymentId: string }

export class CardDeclined extends Error {}

export type Payments = ReturnType<typeof stripePayments>

/**
 * Each seller has their own Stripe account and is the merchant: they pay Stripe's fees and hold the money.
 * We take only our commission. Card numbers are typed on Stripe's pages and never reach this server.
 */
export function stripePayments(key: string, webhookSecrets: string[], options: Stripe.StripeConfig = {}) {
  const stripe = new Stripe(key, { timeout: 10_000, maxNetworkRetries: 1, ...options })
  return {
    async openAccount(kitchenId: string, email: string, name: string) {
      const account = await stripe.v2.core.accounts.create({
        contact_email: email, display_name: name, dashboard: 'full', identity: { country: 'GB' },
        configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
        defaults: { currency: 'gbp', responsibilities: { fees_collector: 'stripe', losses_collector: 'stripe' } },
        metadata: { kitchenId },
      }, { idempotencyKey: `account-${kitchenId}` })
      return account.id
    },
    async onboardingPage(account: string, returnUrl: string) {
      const link = await stripe.v2.core.accountLinks.create({
        account, use_case: { type: 'account_onboarding', account_onboarding: { refresh_url: `${returnUrl}?again`, return_url: returnUrl } },
      })
      return link.url
    },
    async canTakePayments(account: string) {
      const found = await stripe.v2.core.accounts.retrieve(account, { include: ['configuration.merchant'] })
      return found.configuration?.merchant?.capabilities?.card_payments?.status === 'active'
    },
    async orderPage(o: { account: string; orderId: string; title: string; totalPence: number; commissionPence: number; expiresAt: number; returnUrl: string }) {
      const session = await stripe.checkout.sessions.create({
        mode: 'payment', allowed_payment_method_types: ['card'], expires_at: Math.floor(o.expiresAt / 1000),
        line_items: [{ quantity: 1, price_data: { currency: 'gbp', unit_amount: o.totalPence, product_data: { name: o.title } } }],
        payment_intent_data: { ...(o.commissionPence && { application_fee_amount: o.commissionPence }), metadata: { orderId: o.orderId } },
        metadata: { orderId: o.orderId }, success_url: o.returnUrl, cancel_url: o.returnUrl,
      }, { stripeAccount: o.account })
      return { id: session.id, url: session.url! }
    },
    async refund(o: { account: string; orderId: string; paymentId: string; commissionPence: number }) {
      try {
        await stripe.refunds.create({ payment_intent: o.paymentId, ...(o.commissionPence && { refund_application_fee: true }) },
          { stripeAccount: o.account, idempotencyKey: `refund-${o.orderId}` })
      } catch (error) {
        // The seller can also refund from their own Stripe dashboard.
        if (!(error instanceof Stripe.errors.StripeError && error.code === 'charge_already_refunded')) throw error
      }
    },
    async openCustomer(kitchenId: string, email: string, name: string) {
      return (await stripe.customers.create({ email, name, metadata: { kitchenId } }, { idempotencyKey: `customer-${kitchenId}` })).id
    },
    async forgetCustomer(customer: string) { await stripe.customers.del(customer) },
    async saveCardPage(o: { customer: string; kitchenId: string; terms: string; returnUrl: string }) {
      const session = await stripe.checkout.sessions.create({
        mode: 'setup', allowed_payment_method_types: ['card'], customer: o.customer, metadata: { kitchenId: o.kitchenId },
        custom_text: { submit: { message: o.terms } }, success_url: o.returnUrl, cancel_url: o.returnUrl,
      })
      return session.url!
    },
    async commissionPage(o: { customer: string; kitchenId: string; pence: number; returnUrl: string }) {
      const session = await stripe.checkout.sessions.create({
        mode: 'payment', allowed_payment_method_types: ['card'], customer: o.customer,
        line_items: [{ quantity: 1, price_data: { currency: 'gbp', unit_amount: o.pence, product_data: { name: 'First Door Kitchen commission' } } }],
        payment_intent_data: { metadata: { commissionFrom: o.kitchenId } }, success_url: o.returnUrl, cancel_url: o.returnUrl,
      })
      return session.url!
    },
    /** Repeating a call with the same key never charges twice. */
    async chargeCard(o: { customer: string; cardId: string; kitchenId: string; pence: number; key: string }) {
      try {
        const payment = await stripe.paymentIntents.create({
          amount: o.pence, currency: 'gbp', customer: o.customer, payment_method: o.cardId, allowed_payment_method_types: ['card'],
          off_session: true, confirm: true, description: 'First Door Kitchen commission', metadata: { commissionFrom: o.kitchenId },
        }, { idempotencyKey: o.key })
        if (payment.status !== 'succeeded') throw new CardDeclined(payment.status)
        return payment.id
      } catch (error) {
        if (error instanceof Stripe.errors.StripeCardError) throw new CardDeclined(error.message)
        throw error
      }
    },
    async readEvent(body: Buffer, signature: string): Promise<PaymentEvent | undefined> {
      // Stripe signs events from sellers' accounts and from our own with different secrets.
      let event: Stripe.Event | undefined
      for (const secret of webhookSecrets) try { event = stripe.webhooks.constructEvent(body, signature, secret); break } catch {}
      if (!event) throw new Error('The Stripe signature does not match.')
      if (event.type === 'checkout.session.completed') {
        const session = event.data.object
        if (session.mode === 'payment' && event.account && session.payment_status === 'paid' && session.metadata?.orderId) {
          return { kind: 'orderPaid', account: event.account, orderId: session.metadata.orderId, checkoutId: session.id, paymentId: session.payment_intent as string }
        }
        if (session.mode === 'setup' && !event.account && session.metadata?.kitchenId) {
          const setup = await stripe.setupIntents.retrieve(session.setup_intent as string)
          return { kind: 'cardSaved', kitchenId: session.metadata.kitchenId, cardId: setup.payment_method as string }
        }
      }
      if (event.type === 'payment_intent.succeeded' && !event.account && event.data.object.metadata.commissionFrom) {
        const payment = event.data.object
        return { kind: 'commissionPaid', kitchenId: payment.metadata.commissionFrom, pence: payment.amount_received, paymentId: payment.id }
      }
    },
  }
}
