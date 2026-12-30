import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

// Lazy database initialization.
//
// Importing this module must NEVER throw — in particular `next build`
// (page-data collection) runs without DATABASE_URL in many CI/preview
// environments. The Pool + Drizzle client are created on FIRST QUERY;
// a clear, actionable error is thrown at runtime if DATABASE_URL is missing.

type DbClient = ReturnType<typeof drizzle>;

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
  __arenaNextJsDrizzleDb?: DbClient;
};

function createPool(): Pool {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is required. Set it in .env (see .env.example) — the database client initializes lazily on first query."
    );
  }
  const pool =
    globalForDb.__arenaNextJsPostgresqlPool ??
    new Pool({ connectionString: databaseUrl });
  if (process.env.NODE_ENV !== "production") {
    globalForDb.__arenaNextJsPostgresqlPool = pool;
  }
  return pool;
}

function getDb(): DbClient {
  if (globalForDb.__arenaNextJsDrizzleDb) return globalForDb.__arenaNextJsDrizzleDb;
  const db = drizzle(createPool());
  if (process.env.NODE_ENV !== "production") {
    globalForDb.__arenaNextJsDrizzleDb = db;
  }
  return db;
}

/**
 * Lazily-initialized Drizzle client. Drop-in replacement for the previous
 * eager `db` export — same call signature (`db.select / db.insert /
 * db.delete / db.execute`). All property access forwards to the real client,
 * created on first use.
 */
export const db: DbClient = new Proxy({} as DbClient, {
  get(_target, prop) {
    const real = getDb() as unknown as Record<PropertyKey, unknown>;
    const value = real[prop];
    return typeof value === "function"
      ? (value as (...args: unknown[]) => unknown).bind(real)
      : value;
  },
});
