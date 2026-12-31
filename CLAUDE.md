# First Door Kitchen

UK marketplace for home-cooked food. We provide only the app. Sellers are the food businesses, and hold the registration, certificates and insurance.

Before changing or explaining anything here, load the `first-door-kitchen` skill. `README.md` covers running, hosting, payments and releases.

## Rules

- This repository is public. Never commit keys, tokens, customer data or private business plans.
- Work from an issue, on a branch, through a pull request. The title starts with `feat:`, `fix:` or similar, and the description has `Closes #N`.
- Merge only when every check passes on that exact commit. Never skip a check.
- Merging an `android/` or `server/` change to main publishes a GitHub release.
- A feature is finished when the server, Android and iPhone all have it, with tests.
- Database changes only add. Never drop or rename a column that holds data.
- Ask before anything that costs money, creates an account or messages people.

## Wording

- Never tell buyers that a kitchen is "safe" or "checked by us". Say what was done and who did it, such as "Hygiene rating from the Food Standards Agency".
- Never guess an allergen answer. Only the seller answers all 14.
- Use short, plain English. Prefer an icon with a label for screen readers, but always write allergens in words.
