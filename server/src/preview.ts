import type { categories, allergenNames } from './actions.ts'

type Allergen = typeof allergenNames[number]
type Dish = [name: string, pricePence: number, description: string, ingredients: string, ...contains: Allergen[]]
type Example = [name: string, cuisine: string, first: Dish, second: Dish, reviews: [string, string]]

// Fictional menus are never persisted. They have no owner, location or checkout.
const examples: Record<keyof typeof categories, Example[]> = {
  meals: [
    ['Saffron Sundays', 'Pakistani',
      ['Chicken biryani', 950, 'Slow-steamed rice with crisp onions.', 'Chicken, rice, onions, yoghurt, saffron', 'milk'],
      ['Chana masala', 650, 'Ginger chickpeas with a squeeze of lime.', 'Chickpeas, tomato, ginger, lime'],
      ['The onions stayed crisp on the ride home.', 'I’d love a little extra lime with the chickpeas.']],
    ['Island Pot', 'Caribbean',
      ['Jerk chicken', 1050, 'Charred chicken with rice and peas.', 'Chicken, allspice, chilli, rice, kidney beans, coconut'],
      ['Golden plantain', 350, 'A sweet side for two.', 'Plantain, sunflower oil, salt'],
      ['Great smoky flavour and just enough heat.', 'The plantain was the first thing we finished.']],
    ['Lemon Grove', 'Greek',
      ['Spinach pie', 750, 'Two triangles of flaky filo.', 'Wheat flour, spinach, feta, olive oil', 'gluten', 'milk'],
      ['Lemon potatoes', 425, 'Roasted with oregano.', 'Potatoes, lemon, olive oil, oregano'],
      ['Loved the layers of filo.', 'The potatoes could use a bit more lemon.']]],
  bakery: [
    ['Morning Crumb', 'Sourdough',
      ['Country loaf', 525, 'A thick crust and an airy centre.', 'Wheat flour, water, salt', 'gluten'],
      ['Rye rolls', 395, 'Four seeded breakfast rolls.', 'Rye flour, water, yeast, sesame, salt', 'gluten', 'sesame'],
      ['Still lovely toasted on day three.', 'The rolls were just right for lunch.']],
    ['Olive & Salt', 'Italian breads',
      ['Rosemary focaccia', 575, 'A sharing slab with sea salt.', 'Wheat flour, olive oil, rosemary, yeast, salt', 'gluten'],
      ['Olive twists', 320, 'Three savoury breadsticks.', 'Wheat flour, olives, yeast, olive oil', 'gluten'],
      ['Soft middle and beautifully crunchy edges.', 'We dipped the twists in soup. Delicious.']],
    ['The Cardamom Tin', 'Scandinavian buns',
      ['Cardamom knots', 600, 'Two hand-twisted buns.', 'Wheat flour, milk, butter, sugar, yeast, cardamom', 'gluten', 'milk'],
      ['Cinnamon braid', 850, 'Slice and share with coffee.', 'Wheat flour, butter, milk, sugar, yeast, cinnamon', 'gluten', 'milk'],
      ['I could smell the cardamom through the bag.', 'The braid sliced neatly for our coffee break.']]],
  cakes: [
    ['Petal & Sponge', 'Celebration cakes',
      ['Victoria sponge', 2400, 'Raspberry jam and whipped cream for eight.', 'Wheat flour, eggs, butter, sugar, raspberry jam, cream', 'gluten', 'eggs', 'milk'],
      ['Lemon cupcakes', 1200, 'Six little cakes with lemon icing.', 'Wheat flour, eggs, butter, sugar, lemon', 'gluten', 'eggs', 'milk'],
      ['Perfect for a small birthday tea.', 'Really bright lemon icing.']],
    ['Cocoa Window', 'Chocolate bakes',
      ['Dark brownies', 975, 'Four dense chocolate squares.', 'Wheat flour, cocoa, butter, sugar, eggs', 'gluten', 'milk', 'eggs'],
      ['Chocolate mousse', 475, 'A chilled pot with orange zest.', 'Cream, cocoa, sugar, orange', 'milk'],
      ['I saved the corner piece for myself.', 'A little rich for me, lovely to share.']],
    ['Mango Moon', 'Fruit desserts',
      ['Mango cheesecake', 2600, 'A chilled cake for ten.', 'Mango, cream cheese, butter, wheat biscuits, sugar', 'gluten', 'milk'],
      ['Coconut rice pots', 650, 'Two pots topped with mango.', 'Rice, coconut milk, mango, sugar'],
      ['The mango tasted so fresh.', 'Loved the little pots for our picnic.']]],
  chaat: [
    ['Tamarind Lane', 'Street snacks',
      ['Aloo chaat', 525, 'Crisp potatoes with tangy chutney.', 'Potatoes, tamarind, cumin, mint'],
      ['Dahi puri', 600, 'Six shells with yoghurt on the side.', 'Wheat flour, chickpeas, yoghurt, mint', 'gluten', 'milk'],
      ['Packing the chutney separately was clever.', 'I’d pick the dahi puri again.']],
    ['Mint Cart', 'Mumbai snacks',
      ['Bhel puri', 475, 'Puffed rice tossed with lime.', 'Rice, tomato, onion, mint, lime, peanuts', 'peanuts'],
      ['Corn chaat', 425, 'Sweetcorn with chilli butter.', 'Corn, butter, chilli, lime', 'milk'],
      ['The mint really lifted the bhel.', 'My favourite was the sweetcorn.']],
    ['Chai Break', 'Tea and snacks',
      ['Onion pakoras', 480, 'Six crisp fritters.', 'Onion, chickpea flour, cumin, sunflower oil'],
      ['Masala chai', 250, 'Ginger tea for one.', 'Black tea, milk, ginger, sugar, cardamom', 'milk'],
      ['Just the right amount of ginger.', 'Would happily order a bigger bag of pakoras.']]],
  party: [
    ['Gather & Graze', 'Mezze platters',
      ['Mezze board', 3200, 'Hummus and warm flatbreads for eight.', 'Chickpeas, sesame, lemon, wheat flour, olive oil', 'sesame', 'gluten'],
      ['Stuffed vine leaves', 1600, 'Twenty lemon and dill bites.', 'Vine leaves, rice, dill, lemon'],
      ['Easy to lay out before guests arrived.', 'The vine leaves went quickly.']],
    ['Fiesta Table', 'Mexican party food',
      ['Taco tray', 3800, 'Twenty black bean tacos.', 'Corn, black beans, avocado, tomato, coriander'],
      ['Salsa trio', 1150, 'Three dips from mild to hot.', 'Tomato, mango, lime, chilli, onion'],
      ['The kids loved building their tacos.', 'A little more of the mango salsa please!']],
    ['Picnic Club', 'Afternoon tea',
      ['Sandwich platter', 2800, 'Twenty-four cucumber sandwich fingers.', 'Wheat flour, yeast, cucumber, cream cheese', 'gluten', 'milk'],
      ['Mini scones', 1800, 'Twelve with jam and cream.', 'Wheat flour, butter, milk, sugar, jam, cream', 'gluten', 'milk'],
      ['All the sandwiches stayed fresh.', 'Plenty of jam for the whole table.']]],
}

export function previewKitchens(lastDay: string, names: readonly Allergen[]) {
  const kitchens = Object.entries(examples).flatMap(([category, group]) => group.map(([name, cuisine, first, second, comments], index) => {
    const id = `preview-${category}-${index}`
    const delivery = index !== 1
    const reviews = comments.map((comment, i) => ({ rating: i === 0 || index === 1 ? 5 : 4, comment }))
    return {
      id, preview: true, name, cuisine, area: 'Preview', about: `Sample kitchen · ${cuisine}. Not open for orders.`,
      openDays: [5, 6, 0], openFrom: category === 'bakery' ? '08:00' : '11:00', openTo: '18:00',
      noticeHours: category === 'party' || category === 'cakes' ? 48 : 4,
      offersDelivery: delivery, deliveryRadiusKm: delivery ? 5 : 0, deliveryFeePence: delivery ? 250 : 0,
      minimumOrderPence: delivery ? 1000 : 0, accepts: [], payInPersonUpToPence: 0,
      documentsProvided: false, following: false, paused: true,
      reviews, reviewCount: reviews.length, rating: reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length,
      offers: [{ label: ['10% off food', 'Buy one, get one free', 'Free delivery'][index], lastDay }],
      stampCard: { needed: 5, percent: 20, stamps: index + 1 },
      dishes: [first, second].map(([name, pricePence, description, ingredients, ...contains], i) => ({
        id: `${id}-${i}`, category, name, description, pricePence, ingredients, active: false, portionsPerDay: 0, diets: [],
        allergens: Object.fromEntries(names.map(key => [key, contains.includes(key) ? 'contains' : 'does_not_contain'])),
        allergenDetail: contains.includes('gluten') ? (ingredients.includes('Rye') ? 'Rye' : 'Wheat') : '',
      })),
    }
  }))
  return { preview: true, disclaimer: 'Fictional kitchens, reviews, ratings and offers. No orders can be placed.', kitchens, nextOffset: null }
}
