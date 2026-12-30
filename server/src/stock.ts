import type { Db, Row } from './db.ts'

export const units = ['g', 'ml', 'each'] as const

// What each order needs, worked out from the recipes. Dishes without a recipe need nothing.
const needed = `SELECT r.stockId, SUM(r.amount / d.recipePortions * (i->>'quantity')::int) amount
  FROM orders o CROSS JOIN LATERAL jsonb_array_elements(o.items::jsonb) i
  JOIN dishes d ON d.id = i->>'dishId' JOIN recipeItems r ON r.dishId = d.id`

/** Accepted orders set stock aside. This is worked out each time, so a cancelled order frees its stock by itself. */
export const stockRows = (db: Db, kitchenId: string): Promise<Row[]> => db.all(`SELECT s.*, COALESCE(n.amount, 0) reserved FROM stock s
  LEFT JOIN (${needed} WHERE o.kitchenId = ? AND o.status IN ('accepted', 'cooking', 'ready', 'out_for_delivery') GROUP BY r.stockId) n ON n.stockId = s.id
  WHERE s.kitchenId = ? ORDER BY lower(s.name)`, kitchenId, kitchenId)

export const isLow = (s: Row) => s.amount - s.reserved < s.lowAt

/** Takes a completed order's ingredients out of stock. Stops at zero, because the seller's count can be out of date. */
export const useStock = (db: Db, orderId: string) => db.run(
  `UPDATE stock s SET amount = GREATEST(0, s.amount - n.amount) FROM (${needed} WHERE o.id = ? GROUP BY r.stockId) n WHERE s.id = n.stockId`, orderId)
