import pg from 'pg'

// Counts and millisecond times are bigint in Postgres. All of ours fit in a JavaScript number.
pg.types.setTypeParser(pg.types.builtins.INT8, Number)

export type Row = Record<string, any>
export type Db = {
  get: (sql: string, ...values: unknown[]) => Promise<Row | undefined>
  all: (sql: string, ...values: unknown[]) => Promise<Row[]>
  /** Returns how many rows changed. */
  run: (sql: string, ...values: unknown[]) => Promise<number>
  /** Everything inside must use the `tx` it is given, or it would run outside the transaction. */
  atomically: <T>(work: (tx: Db) => Promise<T>) => Promise<T>
  close: () => Promise<void>
}

/** Column names are camelCase, which Postgres only keeps when quoted. Values are always `?`, never part of the text. */
function prepare(sql: string) {
  let n = 0
  return sql.replace(/'[^']*'|\b[a-z]+[A-Z]\w*/g, m => m.startsWith("'") ? m : `"${m}"`).replace(/\?/g, () => `$${++n}`)
}

const schema = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL,
    name TEXT NOT NULL, isAdmin INTEGER NOT NULL DEFAULT 0
  );
  ALTER TABLE users ADD COLUMN IF NOT EXISTS emailConfirmedAt BIGINT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS mfaSecret TEXT, ADD COLUMN IF NOT EXISTS mfaStep BIGINT;
  CREATE TABLE IF NOT EXISTS mfaSetup (userId TEXT PRIMARY KEY, secret TEXT NOT NULL, expiresAt BIGINT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS recalls (
    kitchenId TEXT NOT NULL, incident TEXT NOT NULL, fromDay TEXT NOT NULL, throughDay TEXT NOT NULL,
    instructions TEXT NOT NULL, createdAt BIGINT NOT NULL, PRIMARY KEY (kitchenId, incident)
  );
  CREATE TABLE IF NOT EXISTS staffAudit (staffId TEXT, kitchenId TEXT, event TEXT, createdAt BIGINT);
  CREATE TABLE IF NOT EXISTS signInFailures (email TEXT PRIMARY KEY, count INTEGER NOT NULL, until BIGINT NOT NULL);
  CREATE TABLE IF NOT EXISTS tokens (
    hash TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL,
    clientId TEXT NOT NULL, scopes TEXT NOT NULL, expiresAt BIGINT NOT NULL,
    redirectUri TEXT, challenge TEXT
  );
  CREATE INDEX IF NOT EXISTS tokensByUser ON tokens(userId);
  CREATE INDEX IF NOT EXISTS tokensByExpiry ON tokens(expiresAt);
  CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, redirectUris TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS kitchens (
    id TEXT PRIMARY KEY, ownerId TEXT UNIQUE NOT NULL REFERENCES users(id), photoId TEXT,
    name TEXT NOT NULL, about TEXT NOT NULL, cuisine TEXT NOT NULL,
    address TEXT NOT NULL, postcode TEXT NOT NULL, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    registrationRef TEXT, hygieneCertificateRef TEXT, insuranceRef TEXT, documentsExpire TEXT,
    openDays TEXT NOT NULL, openFrom TEXT NOT NULL, openTo TEXT NOT NULL, noticeHours INTEGER NOT NULL,
    offersDelivery INTEGER NOT NULL, deliveryRadiusKm DOUBLE PRECISION NOT NULL,
    deliveryFeePence INTEGER NOT NULL, minimumOrderPence INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS liveKitchensByPlace ON kitchens USING gist (point(lng, lat)) WHERE status = 'live';
  CREATE TABLE IF NOT EXISTS dishes (
    id TEXT PRIMARY KEY, seq BIGINT GENERATED ALWAYS AS IDENTITY, kitchenId TEXT NOT NULL REFERENCES kitchens(id), photoId TEXT,
    name TEXT NOT NULL, description TEXT NOT NULL, pricePence INTEGER NOT NULL,
    category TEXT NOT NULL DEFAULT 'meals', diets TEXT NOT NULL DEFAULT '[]',
    ingredients TEXT NOT NULL, allergens TEXT NOT NULL, allergenDetail TEXT NOT NULL,
    portionsPerDay INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1
  );
  ALTER TABLE dishes ADD COLUMN IF NOT EXISTS availableFromDay TEXT;
  CREATE INDEX IF NOT EXISTS dishesByKitchen ON dishes(kitchenId);
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, buyerId TEXT NOT NULL REFERENCES users(id), kitchenId TEXT NOT NULL REFERENCES kitchens(id),
    status TEXT NOT NULL, payment TEXT NOT NULL, payToken TEXT UNIQUE NOT NULL,
    fulfilment TEXT NOT NULL, dueAt TEXT NOT NULL, dueDay TEXT NOT NULL,
    deliveryAddress TEXT, note TEXT, allergyNote TEXT, items TEXT NOT NULL,
    subtotalPence INTEGER NOT NULL, deliveryFeePence INTEGER NOT NULL, totalPence INTEGER NOT NULL,
    reason TEXT, courierLat DOUBLE PRECISION, courierLng DOUBLE PRECISION, courierAt TEXT, createdAt BIGINT NOT NULL
  );
  ALTER TABLE orders ADD COLUMN IF NOT EXISTS allergyConsentAt BIGINT;
  CREATE INDEX IF NOT EXISTS ordersByDay ON orders(kitchenId, dueDay);
  CREATE INDEX IF NOT EXISTS ordersByBuyer ON orders(buyerId, createdAt);
  CREATE TABLE IF NOT EXISTS follows (
    userId TEXT NOT NULL REFERENCES users(id), kitchenId TEXT NOT NULL REFERENCES kitchens(id),
    PRIMARY KEY (userId, kitchenId)
  );
  CREATE INDEX IF NOT EXISTS followsByKitchen ON follows(kitchenId);
  CREATE TABLE IF NOT EXISTS lastCalls (kitchenId TEXT NOT NULL REFERENCES kitchens(id), sentAt BIGINT NOT NULL);
  CREATE INDEX IF NOT EXISTS lastCallsByKitchen ON lastCalls(kitchenId, sentAt);
  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY, seq BIGINT GENERATED ALWAYS AS IDENTITY, userId TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL, body TEXT NOT NULL, orderId TEXT, kitchenId TEXT, createdAt BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS notificationsByUser ON notifications(userId, createdAt);
  CREATE TABLE IF NOT EXISTS reviews (
    orderId TEXT PRIMARY KEY REFERENCES orders(id), seq BIGINT GENERATED ALWAYS AS IDENTITY,
    kitchenId TEXT NOT NULL REFERENCES kitchens(id), rating INTEGER NOT NULL, comment TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS reviewsByKitchen ON reviews(kitchenId);
  CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id), kitchenId TEXT NOT NULL REFERENCES kitchens(id),
    reason TEXT NOT NULL, createdAt BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS drafts (userId TEXT NOT NULL REFERENCES users(id), createdAt BIGINT NOT NULL);
  CREATE INDEX IF NOT EXISTS draftsByUser ON drafts(userId, createdAt);
  ALTER TABLE kitchens ADD COLUMN IF NOT EXISTS accepts TEXT NOT NULL DEFAULT '["online"]',
    ADD COLUMN IF NOT EXISTS payInPersonUpToPence INTEGER NOT NULL DEFAULT 5000,
    ADD COLUMN IF NOT EXISTS freeOrdersLeft INTEGER NOT NULL DEFAULT 50,
    ADD COLUMN IF NOT EXISTS owedPence INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE orders ADD COLUMN IF NOT EXISTS payWith TEXT NOT NULL DEFAULT 'online',
    ADD COLUMN IF NOT EXISTS pin TEXT NOT NULL DEFAULT lpad(floor(random() * 10000)::text, 4, '0'),
    ADD COLUMN IF NOT EXISTS wrongPins INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS commissionPence INTEGER;
  CREATE TABLE IF NOT EXISTS ledger (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, kitchenId TEXT NOT NULL REFERENCES kitchens(id),
    orderId TEXT REFERENCES orders(id), kind TEXT NOT NULL, pence INTEGER NOT NULL, createdAt BIGINT NOT NULL,
    UNIQUE (orderId, kind)
  );
  CREATE INDEX IF NOT EXISTS ledgerByKitchen ON ledger(kitchenId, createdAt);
  ALTER TABLE ledger ADD COLUMN IF NOT EXISTS paymentId TEXT UNIQUE;
  ALTER TABLE kitchens ADD COLUMN IF NOT EXISTS stripeAccountId TEXT, ADD COLUMN IF NOT EXISTS stripeReady INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS stripeCheckedAt BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS stripeCustomerId TEXT, ADD COLUMN IF NOT EXISTS cardId TEXT, ADD COLUMN IF NOT EXISTS overdue INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE orders ADD COLUMN IF NOT EXISTS payBy BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS checkoutAt BIGINT NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS checkoutId TEXT, ADD COLUMN IF NOT EXISTS checkoutUrl TEXT,
    ADD COLUMN IF NOT EXISTS paymentId TEXT, ADD COLUMN IF NOT EXISTS refundAt BIGINT, ADD COLUMN IF NOT EXISTS refundProblem TEXT;
  ALTER TABLE orders ADD COLUMN IF NOT EXISTS answerBy BIGINT;
  CREATE INDEX IF NOT EXISTS ordersToAnswer ON orders(answerBy) WHERE status = 'placed';
  ALTER TABLE kitchens ADD COLUMN IF NOT EXISTS pausedUntil BIGINT NOT NULL DEFAULT 0;
  CREATE INDEX IF NOT EXISTS ordersToRefund ON orders(refundAt) WHERE refundAt IS NOT NULL;
  CREATE TABLE IF NOT EXISTS invoices (
    kitchenId TEXT NOT NULL REFERENCES kitchens(id), month TEXT NOT NULL, pence INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open',
    chargeAt BIGINT NOT NULL, tryAt BIGINT, tries INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (kitchenId, month)
  );
  CREATE TABLE IF NOT EXISTS stock (
    id TEXT PRIMARY KEY, kitchenId TEXT NOT NULL REFERENCES kitchens(id), name TEXT NOT NULL, unit TEXT NOT NULL,
    amount DOUBLE PRECISION NOT NULL, lowAt DOUBLE PRECISION NOT NULL DEFAULT 0, pricePence INTEGER, priceAmount DOUBLE PRECISION
  );
  CREATE UNIQUE INDEX IF NOT EXISTS stockByName ON stock(kitchenId, lower(name));
  ALTER TABLE dishes ADD COLUMN IF NOT EXISTS recipePortions INTEGER;
  CREATE TABLE IF NOT EXISTS recipeItems (
    dishId TEXT NOT NULL REFERENCES dishes(id), stockId TEXT NOT NULL REFERENCES stock(id), amount DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (dishId, stockId)
  );
  ALTER TABLE dishes ADD COLUMN IF NOT EXISTS bagFrom BIGINT, ADD COLUMN IF NOT EXISTS bagUntil BIGINT, ADD COLUMN IF NOT EXISTS usualPence INTEGER;
  CREATE TABLE IF NOT EXISTS costs (
    id TEXT PRIMARY KEY, kitchenId TEXT NOT NULL REFERENCES kitchens(id), day TEXT NOT NULL, kind TEXT NOT NULL,
    note TEXT NOT NULL, pence INTEGER NOT NULL, createdAt BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS costsByDay ON costs(kitchenId, day);
  ALTER TABLE kitchens ADD COLUMN IF NOT EXISTS registeredName TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS agreedAt BIGINT,
    ADD COLUMN IF NOT EXISTS foodId TEXT, ADD COLUMN IF NOT EXISTS foodRating TEXT, ADD COLUMN IF NOT EXISTS acceptedRating TEXT,
    ADD COLUMN IF NOT EXISTS checkAt BIGINT, ADD COLUMN IF NOT EXISTS checkNotes TEXT NOT NULL DEFAULT '[]',
    ADD COLUMN IF NOT EXISTS reportHold INTEGER NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS reminded TEXT;
  CREATE INDEX IF NOT EXISTS kitchensToCheck ON kitchens(checkAt) WHERE checkAt IS NOT NULL;
  CREATE INDEX IF NOT EXISTS kitchensByFoodId ON kitchens(foodId);
  ALTER TABLE reports ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'other';
  CREATE TABLE IF NOT EXISTS documents (
    kitchenId TEXT NOT NULL REFERENCES kitchens(id), kind TEXT NOT NULL, photo BYTEA NOT NULL, addedAt BIGINT NOT NULL, PRIMARY KEY (kitchenId, kind)
  );
  CREATE TABLE IF NOT EXISTS devices (token TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id));
  CREATE INDEX IF NOT EXISTS devicesByUser ON devices(userId);
  ALTER TABLE notifications ADD COLUMN IF NOT EXISTS pushedAt BIGINT;
  CREATE INDEX IF NOT EXISTS notificationsToPush ON notifications(createdAt) WHERE pushedAt IS NULL;
  CREATE TABLE IF NOT EXISTS offers (
    id TEXT PRIMARY KEY, kitchenId TEXT NOT NULL REFERENCES kitchens(id), kind TEXT NOT NULL, percent INTEGER, code TEXT,
    lastDay TEXT NOT NULL, orderLimit INTEGER NOT NULL, createdAt BIGINT NOT NULL, endedAt BIGINT
  );
  CREATE INDEX IF NOT EXISTS offersByKitchen ON offers(kitchenId) WHERE endedAt IS NULL;
  ALTER TABLE orders ADD COLUMN IF NOT EXISTS discountPence INTEGER NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS discountKind TEXT, ADD COLUMN IF NOT EXISTS discountLabel TEXT,
    ADD COLUMN IF NOT EXISTS offerId TEXT REFERENCES offers(id), ADD COLUMN IF NOT EXISTS voucherCode TEXT, ADD COLUMN IF NOT EXISTS stampsSpent INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX IF NOT EXISTS ordersByOffer ON orders(offerId) WHERE offerId IS NOT NULL;
  ALTER TABLE kitchens ADD COLUMN IF NOT EXISTS stampsNeeded INTEGER NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS stampsPercent INTEGER NOT NULL DEFAULT 10, ADD COLUMN IF NOT EXISTS stampsFrom BIGINT,
    ADD COLUMN IF NOT EXISTS invitedBy TEXT REFERENCES kitchens(id), ADD COLUMN IF NOT EXISTS inviteRewarded INTEGER NOT NULL DEFAULT 0;
`

function connect(client: pg.Pool | pg.PoolClient, atomically: Db['atomically'], close: Db['close']): Db {
  const query = (sql: string, values: unknown[]) => client.query(prepare(sql), values)
  return {
    get: async (sql, ...values) => (await query(sql, values)).rows[0],
    all: async (sql, ...values) => (await query(sql, values)).rows,
    run: async (sql, ...values) => (await query(sql, values)).rowCount ?? 0,
    atomically, close,
  }
}

export async function openDb(connectionString = process.env.DATABASE_URL ?? 'postgres://fdk:fdk@localhost:5433/fdk'): Promise<Db> {
  // Small hosted databases allow about 20 connections, and two servers share them.
  const pool = new pg.Pool({ connectionString, max: 8, connectionTimeoutMillis: 5000 })
  pool.on('error', error => console.error('Database connection lost:', error.message))
  const db = connect(pool, async work => {
    const client = await pool.connect()
    let broken: Error | undefined
    try {
      await client.query('BEGIN')
      // A nested call joins the same transaction.
      const tx = connect(client, inner => inner(tx), async () => {})
      const result = await work(tx)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(e => { broken = e })
      throw error
    } finally { client.release(broken) }
  }, () => pool.end())
  // shortcut: this only adds missing tables and columns. Use numbered migrations before the first change that alters or removes real data.
  await db.atomically(async tx => {
    await tx.run('SELECT pg_advisory_xact_lock(8420)') // two servers may start together
    await tx.run(schema)
  })
  return db
}
