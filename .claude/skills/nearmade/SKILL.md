---
name: nearmade
description: How the Nearmade app works - server, Android, iPhone, business rules, tests and releases. Use before changing, explaining, running or releasing anything in this repository.
---

# Nearmade

## Current state

This file does not list progress, because it would go out of date. Look instead:

```sh
gh release list -L 5; gh pr list; gh issue list
```

`README.md` lists what is missing before real customers, under "Before real customers".

## How it fits together

Every feature is one `action(name, scope, readOnly, description, input, run)` on the server. That one entry becomes the app API (`POST /api/<name>`), an MCP tool, an `nearmade` command and an `/openapi.json` path. The scope is `order`, `kitchen`, `admin`, or none for public search. Assistants never get `admin`.

| File in `server/src` | What it holds |
|---|---|
| `actions.ts` | Kitchens, dishes, orders, reviews, reports, staff actions, shared helpers |
| `checks.ts` | Automatic seller checks and document reminders |
| `billing.ts`, `stripe.ts` | Payments, refunds, commission invoices |
| `offers.ts`, `discounts.ts` | Seller offers, voucher codes, stamp cards, the price of an order, seller invites |
| `pantry.ts`, `stock.ts` | Stock, recipes, party estimates |
| `money.ts` | Bills, costs, monthly profit |
| `ai.ts` | Listing drafts, recipes and bill reading with Claude |
| `dishes.ts` | Common dishes that fill in the dish form. They remind about allergens and never answer one |
| `auth.ts` | Sign-in, OAuth for assistants, account deletion |
| `db.ts` | Schema and database access |
| `push.ts` | Alerts to phones through APNs and Firebase, from the `notifications` table |
| `photo.ts` | Photo cleaning and storage |
| `app.ts`, `main.ts` | Web server, and the jobs that run every minute |

Android (`android/app/src/main/java/uk/co/nearmade`) and iPhone (`ios/App`) use the same split: buyer screens in `BuyerScreens.kt` and `Browse.swift`, seller screens in `SellerScreens.kt` and `Seller.swift`, data types in `Models.kt` and `Api.swift`, shared look in `Look.kt` and `Look.swift`.

## Business rules

- Commission is 10% of the food price after any discount. Each kitchen's first 50 completed orders are free.
- Sellers have their own Stripe account and pay the card fee. Stripe sends us only the commission.
- Commission on cash and in-person card orders is invoiced on the 1st and charged 3 days later. At £50 owed, buyers can only pay online.
- Sellers have 2 hours to answer a same-day order. They have 6 hours for a later day or for 20 or more portions. `answerTime` handles nights and short notice. Unanswered orders are cancelled and refunded.
- "Busy" pauses advance orders until UK midnight or the chosen return day.
- Sellers pay for their own offers, codes and stamp rewards. Each order gets one discount, the one that saves the buyer most. Ready-now food gets none. `bestDiscount` decides, and the apps ask `price_order`, so never work out a discount in an app.
- A seller who invites another gets 10 more commission-free orders when the new kitchen completes its first order.
- Surprise bags are for collection today, and show every allergen they could contain.
- A home address stays private until the seller accepts the order. A PIN finishes the order.
- An assistant can prepare an order. Only a person can pay, on the payment page.
- Staff review submissions and renewals. See `README.md` and `PILOT.md`.

## Adding a feature

1. Add the action. If it is in a new file, import that file in `app.ts` and `cli.ts`.
2. Add columns with `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` in `db.ts`.
3. Put outside services on `Context`, so tests can pass a stand-in. Tests must not call real services.
4. Add new fields to `Models.kt` and `Api.swift` as optional. Old apps must keep working with a new server.
5. Update both apps, the tests and `README.md`.

## Things that go wrong

- SQL uses `?` for values, so a query cannot contain a literal `?`. camelCase names are quoted for you, but not in `psql`.
- Inside `atomically`, use the `c` it gives you, or the query runs outside the transaction.
- Lock the kitchen before the order, always with `hold`.
- Two servers run at once. Every-minute jobs must be safe to run twice.
- Certificates show home addresses. Keep them in the `documents` table and never use the public `/photos` address.
- Many lines are long. A `//` comment in the middle of one removes the rest of it, and the type check may not notice.
- Android stops if a required field is missing from an answer. Open the app after changing `kitchenView` or an order's shape.

## Checking a change

```sh
cd server && docker compose up -d --wait && npm run typecheck && npm test
cd android && ./gradlew testDebugUnitTest lintDebug assembleDebug
cd ios && xcodegen && xcodebuild -project Nearmade.xcodeproj -scheme Nearmade -destination 'platform=iOS Simulator,name=iPhone 18 Pro' test
```

Then open the changed screens. `npm run dev` starts a server with demo data, and `README.md` has the demo sign-ins. The Android app needs `adb reverse tcp:8420 tcp:8420`.
