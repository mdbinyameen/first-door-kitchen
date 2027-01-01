import type { Db } from './db.ts'

/** Enable only after the operator has approved its retention schedule. Keep the financial ledger intact. */
export async function sweepPrivateData(db: Db, now = Date.now(), days = Number(process.env.PRIVATE_ORDER_DAYS)) {
  await db.run('DELETE FROM mfaSetup WHERE expiresAt <= ?', now)
  await db.run('DELETE FROM tokens WHERE expiresAt <= ?', now)
  await db.run('DELETE FROM signInFailures WHERE until < ?', now)
  if (!Number.isSafeInteger(days) || days < 1 || days > 3650) return
  const cutoff = now - days * 86400_000
  await db.run(`UPDATE orders SET deliveryAddress = NULL, note = NULL, allergyNote = NULL,
      courierLat = NULL, courierLng = NULL, courierAt = NULL, allergyConsentAt = NULL
    WHERE (status IN ('completed', 'cancelled', 'rejected') OR (status = 'awaiting_payment' AND payBy < ?))
      AND createdAt < ? AND dueAt::timestamptz < to_timestamp(?::float8 / 1000)
      AND (deliveryAddress IS NOT NULL OR note IS NOT NULL OR allergyNote IS NOT NULL OR courierAt IS NOT NULL)`,
    cutoff, cutoff, cutoff)
}
