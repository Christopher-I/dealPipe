/**
 * Postgres access for the record layer.
 *
 * One pool per process, cached on globalThis so Next's dev server doesn't open
 * a new pool on every hot reload. Everything is driven off DATABASE_URL, so
 * pointing this at Supabase instead of a local cluster is an env change and
 * nothing else.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { Pool, type QueryResultRow } from "pg";

// Relative, not aliased: everything under lib/ stays runnable by `node --test`
// with no bundler or path config. That is what makes the rules and write layer
// testable without a model in the loop.
import { DEALS } from "../data/seed";

type Globals = typeof globalThis & {
  __dealpipePool?: Pool;
  __dealpipeReady?: Promise<void>;
};

const g = globalThis as Globals;

export function getPool(): Pool {
  if (!g.__dealpipePool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        "DATABASE_URL is not set. Copy .env.local.example to .env.local and point it at a Postgres instance.",
      );
    }
    g.__dealpipePool = new Pool({
      connectionString,
      max: 10,
      // Supabase and most hosted Postgres require TLS; a local cluster doesn't.
      ssl: /supabase|neon|render|amazonaws/.test(connectionString)
        ? { rejectUnauthorized: false }
        : undefined,
    });
  }
  return g.__dealpipePool;
}

export async function query<T extends QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  await ensureDb();
  const result = await getPool().query<T>(sql, params);
  return result.rows;
}

/** Same as query() but skips the readiness check — for use during migration. */
export async function rawQuery<T extends QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const result = await getPool().query<T>(sql, params);
  return result.rows;
}

export async function withTransaction<T>(
  fn: (client: import("pg").PoolClient) => Promise<T>,
): Promise<T> {
  await ensureDb();
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Applies the schema and seeds the deal record, once per process.
 *
 * The schema is CREATE ... IF NOT EXISTS throughout and the seed is an upsert
 * that does nothing on conflict, so this is safe to call on every entry point.
 */
export function ensureDb(): Promise<void> {
  if (!g.__dealpipeReady) {
    g.__dealpipeReady = migrate().catch((err) => {
      // Don't cache a failed migration — the next request should retry.
      g.__dealpipeReady = undefined;
      throw err;
    });
  }
  return g.__dealpipeReady;
}

async function migrate(): Promise<void> {
  const schemaPath = path.join(process.cwd(), "lib", "db", "schema.sql");
  const schema = await readFile(schemaPath, "utf8");
  await rawQuery(schema);
  await seedDeals();
}

/**
 * Lifts the generated TS fixtures into Postgres so the record layer has
 * something true to be. Orgs, users and properties stay in the fixtures — they
 * don't change, so moving them buys nothing.
 */
async function seedDeals(): Promise<void> {
  const [{ count }] = await rawQuery<{ count: string }>(
    "select count(*)::text as count from deals",
  );
  if (Number(count) > 0) return;

  const values: unknown[] = [];
  const tuples = DEALS.map((d, i) => {
    const o = i * 10;
    values.push(
      d.id,
      d.orgId,
      d.propertyId,
      d.name,
      d.stage,
      d.amountUsd,
      d.probability,
      d.ownerId,
      d.expectedClose,
      d.notes,
    );
    return `($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6},$${o + 7},$${o + 8},$${o + 9},$${o + 10})`;
  });

  if (!tuples.length) return;

  await rawQuery(
    `insert into deals
       (id, org_id, property_id, name, stage, amount_usd, probability, owner_id, expected_close, notes)
     values ${tuples.join(",")}
     on conflict (id) do nothing`,
    values,
  );
}
