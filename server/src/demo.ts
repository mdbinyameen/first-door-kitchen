import { allergenNames, runAction, type Context, type Scope } from './actions.ts'
import { readBill, writeDraft, writeRecipe } from './ai.ts'
import { signUp } from './auth.ts'
import type { Db } from './db.ts'

export const demoPassword = 'demo-kitchen'

/** Sample sellers for local use. Buyer sign-in: buyer@example.com. */
export async function seedDemo(db: Db, baseUrl: string) {
  if (await db.get('SELECT 1 FROM users')) return
  const sellers = [
    { email: 'amina@example.com', name: 'Amina', kitchen: { name: "Amina's Weekend Biryani", cuisine: 'Pakistani', about: 'Slow-cooked biryani and curries, made to order at weekends.', postcode: 'E17 7JN', lat: 51.5843, lng: -0.0216, openDays: [0, 6], noticeHours: 18, offersDelivery: true, deliveryRadiusKm: 5, deliveryFeePence: 250, minimumOrderPence: 1000, accepts: ['online', 'cash'] },
      dishes: [
        { name: 'Chicken biryani', category: 'meals', diets: ['halal'], description: 'Basmati rice layered with spiced chicken and fried onion.', pricePence: 950, ingredients: 'Basmati rice, chicken, yoghurt, onion, tomato, ginger, garlic, spices', contains: ['milk'], may: ['mustard', 'nuts'], detail: 'May contain almond' },
        { name: 'Chana masala', category: 'meals', diets: ['vegan', 'halal'], description: 'Chickpeas in a tomato and ginger sauce.', pricePence: 650, ingredients: 'Chickpeas, tomato, onion, ginger, garlic, spices', contains: [], may: ['mustard'], detail: '' }] },
    { email: 'grace@example.com', name: 'Grace', kitchen: { name: "Grace's Bakes", cuisine: 'Cakes and bakes', about: 'Celebration cakes and party trays. Order early.', postcode: 'E17 9QT', lat: 51.5902, lng: -0.0101, openDays: [1, 2, 3, 4, 5, 6], noticeHours: 48, offersDelivery: false, deliveryRadiusKm: 0, deliveryFeePence: 0, minimumOrderPence: 1500, accepts: ['online'] },
      dishes: [{ name: 'Lemon drizzle loaf', category: 'bakery', diets: ['vegetarian'], description: 'Serves eight.', pricePence: 1500, ingredients: 'Wheat flour, butter, sugar, eggs, lemon', contains: ['gluten', 'milk', 'eggs'], may: ['nuts'], detail: 'Wheat. May contain almond and hazelnut' },
        { name: 'Vanilla birthday cake', category: 'cakes', diets: ['vegetarian'], description: 'Three layers with buttercream. Serves sixteen.', pricePence: 4200, ingredients: 'Wheat flour, butter, sugar, eggs, milk, vanilla', contains: ['gluten', 'milk', 'eggs'], may: ['nuts'], detail: 'Wheat. May contain almond and hazelnut' }] },
    { email: 'priya@example.com', name: 'Priya', kitchen: { name: "Priya's Chaat Corner", cuisine: 'Indian street food', about: 'Chaat, samosas and party trays, all vegetarian.', postcode: 'E17 4QH', lat: 51.5871, lng: -0.0352, openDays: [4, 5, 6, 0], noticeHours: 12, offersDelivery: true, deliveryRadiusKm: 4, deliveryFeePence: 200, minimumOrderPence: 800, accepts: ['online', 'card', 'cash'] },
      dishes: [
        { name: 'Samosa chaat', category: 'chaat', diets: ['vegetarian'], description: 'Crushed samosa with chickpeas, yoghurt and tamarind chutney.', pricePence: 550, ingredients: 'Wheat flour, potato, peas, chickpeas, yoghurt, tamarind, spices', contains: ['gluten', 'milk'], may: ['mustard'], detail: 'Wheat' },
        { name: 'Party samosa tray', category: 'party', diets: ['vegan'], description: 'Fifty small vegetable samosas with two chutneys.', pricePence: 3500, ingredients: 'Wheat flour, potato, peas, oil, tamarind, mint, spices', contains: ['gluten'], may: ['mustard'], detail: 'Wheat' }] },
  ]
  for (const { email, name, kitchen: { lat, lng, ...kitchen }, dishes } of sellers) {
    await signUp(db, { email, name, password: demoPassword })
    const { id } = await db.get('SELECT id FROM users WHERE email = ?', email) as { id: string }
    const c: Context = { db, baseUrl, now: () => new Date(), findPostcode: async () => ({ lat, lng }), writeDraft, writeRecipe, readBill, user: { id, name, scopes: ['order', 'kitchen', 'admin'] as Scope[] } }
    const saved = await runAction('save_kitchen', { ...kitchen, address: '1 Example Street', openFrom: '11:00', openTo: '20:00' }, c) as { id: string }
    for (const { contains, may, detail, ...dish } of dishes as (typeof sellers)[number]['dishes']) {
      await runAction('save_dish', { ...dish, allergenDetail: detail, portionsPerDay: 20, allergens: Object.fromEntries(allergenNames.map(a =>
        [a, (contains as string[]).includes(a) ? 'contains' : (may as string[]).includes(a) ? 'may_contain' : 'does_not_contain'])) }, c)
    }
    await runAction('submit_kitchen_documents', { registrationRef: 'DEMO', hygieneCertificateRef: 'DEMO', insuranceRef: 'DEMO', documentsExpire: '2099-01-01', sellerIsResponsible: true }, c)
    await runAction('review_kitchen', { kitchenId: saved.id, decision: 'approve', message: 'Demo kitchen' }, c)
  }
  await signUp(db, { email: 'buyer@example.com', name: 'Sam', password: demoPassword })
}
