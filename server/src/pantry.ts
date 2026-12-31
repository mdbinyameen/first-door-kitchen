import { randomUUID } from 'node:crypto'
import * as z from 'zod/v4'
import { action, ActionError, atomically, countHelp, hold, insert, myKitchen, update, type Context } from './actions.ts'
import type { Row } from './db.ts'
import { isLow, stockRows, units } from './stock.ts'

export const id = z.string().min(1).max(64)
export const name = z.string().trim().min(1).max(60)
const amount = z.number().min(0).max(10_000_000)
export const some = amount.gt(0)
export const unit = z.enum(units).describe('g for weight, ml for liquids, each for things you count. Convert kg and litres first.')
const tidy = (value: number) => Math.round(value * 100) / 100

const itemView = (s: Row) => ({
  id: s.id as string, name: s.name as string, unit: s.unit as typeof units[number], amount: tidy(s.amount), reserved: tidy(s.reserved), free: tidy(s.amount - s.reserved),
  lowAt: s.lowAt as number, low: isLow(s), pricePence: s.pricePence as number | null, priceAmount: s.priceAmount as number | null,
})
/** Null when any price is missing, so a part total is never shown as the whole cost. */
export const costOf = (items: { item: Row; amount: number }[]) => items.some(i => i.item.pricePence === null) ? null
  : Math.round(items.reduce((sum, i) => sum + i.item.pricePence / i.item.priceAmount * i.amount, 0))

export async function pantry(c: Context, kitchenId: string) {
  const stock = await stockRows(c.db, kitchenId)
  const dishes = await c.db.all('SELECT id, name, pricePence, recipePortions FROM dishes WHERE kitchenId = ? AND bagUntil IS NULL ORDER BY seq', kitchenId)
  const parts = await c.db.all('SELECT r.* FROM recipeItems r JOIN dishes d ON d.id = r.dishId WHERE d.kitchenId = ?', kitchenId)
  const recipes = dishes.map(d => ({ dish: d, items: parts.filter(p => p.dishId === d.id).map(p => ({ item: stock.find(s => s.id === p.stockId)!, amount: p.amount as number })) }))
  return { stock, recipes }
}
const pantryView = async (c: Context, kitchenId: string) => {
  const { stock, recipes } = await pantry(c, kitchenId)
  return {
    items: stock.map(itemView),
    recipes: recipes.map(({ dish, items }) => {
      const cost = items.length ? costOf(items) : null
      return {
        dishId: dish.id as string, name: dish.name as string, pricePence: dish.pricePence as number, portions: dish.recipePortions as number | null,
        costPerPortionPence: cost === null ? null : Math.round(cost / dish.recipePortions),
        items: items.map(i => ({ name: i.item.name as string, unit: i.item.unit as string, amount: i.amount })),
      }
    }),
  }
}

action('get_pantry', 'kitchen', true, "The seller's stock of ingredients and the recipe for each dish. \"reserved\" is set aside for accepted orders. A null cost means a price is missing.", {},
  async (_, c) => pantryView(c, (await myKitchen(c)).id))

action('save_stock_item', 'kitchen', false, 'Add an ingredient to stock, or change one by passing itemId. "amount" is the full amount the seller has now.',
  {
    itemId: id.optional(), name, unit, amount, lowAt: amount.default(0).describe('Warn when less than this is free'),
    pricePence: z.int().min(0).max(10_000_000).optional().describe('What the last pack cost'), priceAmount: some.optional().describe('How much was in that pack, in the same unit'),
  },
  ({ itemId, ...input }, c) => atomically(c, async c => {
    if ((input.pricePence === undefined) !== (input.priceAmount === undefined)) throw new ActionError('Give both the pack price and the pack size.')
    const k = await myKitchen(c, hold)
    const same = await c.db.get('SELECT id FROM stock WHERE kitchenId = ? AND lower(name) = lower(?)', k.id, input.name)
    if (same && same.id !== itemId) throw new ActionError(`${input.name} is already in your stock.`)
    const row = { ...input, pricePence: input.pricePence ?? null, priceAmount: input.priceAmount ?? null }
    if (itemId) {
      const old = await c.db.get('SELECT unit, EXISTS (SELECT 1 FROM recipeItems WHERE stockId = stock.id) used FROM stock WHERE id = ? AND kitchenId = ?', itemId, k.id)
      if (!old) throw new ActionError('Ingredient not found.', 404)
      if (old.used && old.unit !== input.unit) throw new ActionError(`Your recipes measure ${input.name} in ${old.unit}, so its unit can't change.`)
      await update(c.db, 'stock', itemId, row)
    } else await insert(c.db, 'stock', { id: randomUUID(), kitchenId: k.id, ...row })
    return pantryView(c, k.id)
  }))

action('remove_stock_item', 'kitchen', false, 'Remove an ingredient that no recipe uses.', { itemId: id }, (input, c) => atomically(c, async c => {
  const k = await myKitchen(c, hold)
  const used = await c.db.get('SELECT d.name FROM recipeItems r JOIN dishes d ON d.id = r.dishId WHERE r.stockId = ? AND d.kitchenId = ?', input.itemId, k.id)
  if (used) throw new ActionError(`${used.name} uses this. Take it out of that recipe first.`)
  if (!await c.db.run('DELETE FROM stock WHERE id = ? AND kitchenId = ?', input.itemId, k.id)) throw new ActionError('Ingredient not found.', 404)
  return pantryView(c, k.id)
}))

/** Finds an ingredient by name, or adds it with none left. The caller holds the kitchen. */
export async function stockId(c: Context, kitchenId: string, item: { name: string; unit: string }): Promise<string> {
  const known = await c.db.get('SELECT id, name, unit FROM stock WHERE kitchenId = ? AND lower(name) = lower(?)', kitchenId, item.name)
  if (known && known.unit !== item.unit) throw new ActionError(`Your stock measures ${known.name} in ${known.unit}. Use the same unit here.`)
  if (known) return known.id
  const id = randomUUID()
  await insert(c.db, 'stock', { id, kitchenId, name: item.name, unit: item.unit, amount: 0 })
  return id
}

const recipe = {
  portions: z.int().min(1).max(1000).describe('How many portions these amounts make'),
  items: z.array(z.strictObject({ name, unit, amount: some })).max(60),
}
async function ownDish(c: Context, kitchenId: string, dishId: string) {
  const dish = await c.db.get('SELECT * FROM dishes WHERE id = ? AND kitchenId = ? AND bagUntil IS NULL', dishId, kitchenId)
  if (!dish) throw new ActionError('Dish not found.', 404)
  return dish
}

action('save_recipe', 'kitchen', false, 'Replace the recipe for a dish. Ingredients that are not in stock yet are added with none left. This never changes the ingredients or allergens buyers see: update the dish if the recipe adds something.',
  { dishId: id, ...recipe }, (input, c) => atomically(c, async c => {
    const k = await myKitchen(c, hold)
    const dish = await ownDish(c, k.id, input.dishId)
    const names = input.items.map(i => i.name.toLowerCase())
    const twice = input.items.find((_, i) => names.indexOf(names[i]) !== i)
    if (twice) throw new ActionError(`${twice.name} is in the recipe twice.`)
    await c.db.run('DELETE FROM recipeItems WHERE dishId = ?', dish.id)
    await update(c.db, 'dishes', dish.id, { recipePortions: input.portions })
    for (const item of input.items) await insert(c.db, 'recipeItems', { dishId: dish.id, stockId: await stockId(c, k.id, item), amount: item.amount })
    return pantryView(c, k.id)
  }))

action('draft_recipe', 'kitchen', true, 'Suggest a basic recipe for a dish, with amounts. Nothing is saved and amounts are estimates: the seller must check them before save_recipe.',
  { dishId: id, portions: recipe.portions.default(10) }, async (input, c) => {
    const k = await myKitchen(c)
    const dish = await ownDish(c, k.id, input.dishId)
    await countHelp(c)
    const stock = await stockRows(c.db, k.id)
    const { items } = await c.writeRecipe({ name: dish.name, description: dish.description, ingredients: dish.ingredients, portions: input.portions, stock: stock.map(s => `${s.name} (${s.unit})`) })
    // The seller's own unit wins. A suggestion in another unit could not be saved, so it is left out.
    const fits = (i: typeof items[number]) => recipe.items.element.safeParse(i).success && !stock.some(s => s.name.toLowerCase() === i.name.toLowerCase() && s.unit !== i.unit)
    return { portions: input.portions, items: items.filter(fits).slice(0, 60) }
  })

action('estimate_order', 'kitchen', true, 'Work out a party or large order from the recipes: what is needed, what is free in stock, what to buy and what it costs. A null cost means a price is missing.',
  { dishes: z.array(z.strictObject({ dishId: id, portions: z.int().min(1).max(5000) })).min(1).max(30) }, async (input, c) => {
    const { recipes } = await pantry(c, (await myKitchen(c)).id)
    const needed = new Map<Row, number>(), withoutRecipe: string[] = []
    let menuPence = 0
    for (const { dishId, portions } of input.dishes) {
      const found = recipes.find(r => r.dish.id === dishId)
      if (!found) throw new ActionError('Dish not found.', 404)
      menuPence += found.dish.pricePence * portions
      if (!found.items.length) withoutRecipe.push(found.dish.name)
      for (const { item, amount } of found.items) needed.set(item, (needed.get(item) ?? 0) + amount / found.dish.recipePortions * portions)
    }
    const items = [...needed].map(([item, amount]) => ({ item, amount, buy: Math.max(0, amount - Math.max(0, item.amount - item.reserved)) }))
    const total = (rows: { item: Row; amount: number }[]) => withoutRecipe.length ? null : costOf(rows)
    return {
      items: items.map(({ item, amount, buy }) => ({ name: item.name as string, unit: item.unit as string, needed: tidy(amount), free: tidy(Math.max(0, item.amount - item.reserved)), buy: tidy(buy), costPence: costOf([{ item, amount }]) })),
      menuPence, costPence: total(items), buyPence: total(items.filter(i => i.buy > 0).map(i => ({ item: i.item, amount: i.buy }))),
      withoutRecipe, withoutPrice: items.filter(i => i.item.pricePence === null).map(i => i.item.name as string),
    }
  })
