import { DatabaseSync } from 'node:sqlite'

// shortcut: one SQLite file on one server; move to Postgres when a second server instance is needed.
export function openDb(path: string) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL,
      name TEXT NOT NULL, isAdmin INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS tokens (
      hash TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL,
      clientId TEXT NOT NULL, scopes TEXT NOT NULL, expiresAt INTEGER NOT NULL,
      redirectUri TEXT, challenge TEXT
    );
    CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, redirectUris TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS kitchens (
      id TEXT PRIMARY KEY, ownerId TEXT UNIQUE NOT NULL REFERENCES users(id),
      name TEXT NOT NULL, about TEXT NOT NULL, cuisine TEXT NOT NULL,
      address TEXT NOT NULL, postcode TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      registrationRef TEXT, hygieneCertificateRef TEXT, insuranceRef TEXT, documentsExpire TEXT,
      openDays TEXT NOT NULL, openFrom TEXT NOT NULL, openTo TEXT NOT NULL, noticeHours INTEGER NOT NULL,
      offersDelivery INTEGER NOT NULL, deliveryRadiusKm REAL NOT NULL,
      deliveryFeePence INTEGER NOT NULL, minimumOrderPence INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY, kitchenId TEXT NOT NULL REFERENCES kitchens(id),
      name TEXT NOT NULL, description TEXT NOT NULL, pricePence INTEGER NOT NULL,
      ingredients TEXT NOT NULL, allergens TEXT NOT NULL, allergenDetail TEXT NOT NULL,
      portionsPerDay INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, buyerId TEXT NOT NULL REFERENCES users(id), kitchenId TEXT NOT NULL REFERENCES kitchens(id),
      status TEXT NOT NULL, payment TEXT NOT NULL, payToken TEXT UNIQUE NOT NULL,
      fulfilment TEXT NOT NULL, dueAt TEXT NOT NULL, dueDay TEXT NOT NULL,
      deliveryAddress TEXT, note TEXT, allergyNote TEXT, items TEXT NOT NULL,
      subtotalPence INTEGER NOT NULL, deliveryFeePence INTEGER NOT NULL, totalPence INTEGER NOT NULL,
      reason TEXT, courierLat REAL, courierLng REAL, courierAt TEXT, createdAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ordersByDay ON orders(kitchenId, dueDay);
    CREATE TABLE IF NOT EXISTS follows (
      userId TEXT NOT NULL REFERENCES users(id), kitchenId TEXT NOT NULL REFERENCES kitchens(id),
      PRIMARY KEY (userId, kitchenId)
    );
    CREATE TABLE IF NOT EXISTS lastCalls (kitchenId TEXT NOT NULL REFERENCES kitchens(id), sentAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, body TEXT NOT NULL,
      orderId TEXT, kitchenId TEXT, createdAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reviews (
      orderId TEXT PRIMARY KEY REFERENCES orders(id), kitchenId TEXT NOT NULL REFERENCES kitchens(id),
      rating INTEGER NOT NULL, comment TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id), kitchenId TEXT NOT NULL REFERENCES kitchens(id),
      reason TEXT NOT NULL, createdAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS drafts (userId TEXT NOT NULL REFERENCES users(id), createdAt INTEGER NOT NULL);
  `)
  // Columns added after the first release, so older databases gain them too.
  for (const [table, column, type] of [
    ['kitchens', 'photoId', 'TEXT'], ['dishes', 'photoId', 'TEXT'],
    ['dishes', 'category', "TEXT NOT NULL DEFAULT 'meals'"], ['dishes', 'diets', "TEXT NOT NULL DEFAULT '[]'"],
  ]) {
    if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }
  return db
}
export type Db = ReturnType<typeof openDb>
