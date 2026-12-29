import { randomUUID } from "node:crypto";
import pg from "pg";
import { inject } from "vitest";
import { createDb, runMigrations } from "../src/db/client.js";

declare module "vitest" {
  interface ProvidedContext {
    suiteDatabase: string;
  }
}

export function disposableDatabaseUrl(value: string | undefined): URL {
  const url = value === undefined ? null : URL.parse(value);
  if (
    !url ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    !url.username ||
    !url.port ||
    !/^\/diary_[a-z0-9_]+$/.test(url.pathname) ||
    url.search ||
    url.hash
  )
    throw new Error("Explicit loopback test database required");
  return url;
}

async function databaseIdentity(pool: pg.Pool, database: string, role: string) {
  const result = await pool.query<{ eligible: boolean }>(
    `SELECT current_database() = $1 AND current_user = $2 AND current_setting('server_version_num')::int BETWEEN 160000 AND 169999
      AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolcreatedb) AS eligible`,
    [database, role],
  );
  if (!result.rows[0]?.eligible) throw new Error("Ineligible PostgreSQL test service");
}

export function createPool() {
  const url = disposableDatabaseUrl(process.env.TEST_DATABASE_URL);
  const name = inject("suiteDatabase");
  if (!/^diary_suite_[a-f0-9]{32}$/.test(name)) throw new Error("Missing isolated test database");
  url.pathname = "/" + name;
  return new pg.Pool({ connectionString: url.toString() });
}

export async function createTestDatabase(kind: "suite" | "eval") {
  const url = disposableDatabaseUrl(process.env.TEST_DATABASE_URL);
  const role = decodeURIComponent(url.username);
  const admin = new pg.Pool({ connectionString: url.toString() });
  const database = `diary_${kind}_${randomUUID().replaceAll("-", "")}`;
  try {
    await databaseIdentity(admin, url.pathname.slice(1), role);
    await admin.query(`CREATE DATABASE "${database}"`);
  } catch (error) {
    await admin.end();
    throw error;
  }

  const drop = async () => {
    try {
      await admin.query(`DROP DATABASE "${database}"`);
    } finally {
      await admin.end();
    }
  };
  url.pathname = "/" + database;
  const pool = new pg.Pool({ connectionString: url.toString() });
  try {
    await databaseIdentity(pool, database, role);
    await runMigrations(createDb(pool));
    return { database, pool, drop };
  } catch (error) {
    try {
      await pool.end();
    } finally {
      await drop();
    }
    throw error;
  }
}
