import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allergenNames, categories } from '../src/actions.ts'
import { commonDishes } from '../src/dishes.ts'

/** A word in the ingredients that must come with a reminder. */
const reminders: [RegExp, typeof allergenNames[number]][] = [
  [/(?<!gram |rice )flour|semolina|cracked wheat|barley|pasta|bread|filo|biscuits|wrappers|soy sauce/i, 'gluten'],
  [/(?<!coconut )milk|butter|ghee|yoghurt|cream|paneer|cheese/i, 'milk'],
  [/\beggs?\b|mayonnaise/i, 'eggs'], [/prawn|shrimp|crayfish/i, 'crustaceans'], [/(?<!shell)fish|tuna|Worcestershire/i, 'fish'],
  [/almond|cashew|walnut|pistachio/i, 'nuts'], [/peanut/i, 'peanuts'], [/sesame|tahini/i, 'sesame'], [/soy sauce|tofu/i, 'soya'],
  [/mustard/i, 'mustard'], [/celery|stock cube/i, 'celery'],
]

test('every common dish reminds the seller about each allergen in its own ingredients', () => {
  assert.equal(new Set(commonDishes.map(d => d[0])).size, commonDishes.length)
  for (const [name, category, description, ingredients, check] of commonDishes) {
    assert.ok(category in categories && description && ingredients, name)
    for (const allergen of Object.keys(check)) assert.ok((allergenNames as readonly string[]).includes(allergen), `${name}: ${allergen}`)
    for (const [word, allergen] of reminders) if (word.test(ingredients)) assert.ok(allergen in check, `${name} has ${ingredients.match(word)![0]} but no reminder about ${allergen}`)
  }
})
