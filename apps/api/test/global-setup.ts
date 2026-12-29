import type { TestProject } from "vitest/node";
import { createTestDatabase } from "./db.js";

export default async function setup(project: TestProject) {
  const { database, pool, drop } = await createTestDatabase("suite");
  try {
    await pool.end();
    project.provide("suiteDatabase", database);
    return drop;
  } catch (error) {
    await drop();
    throw error;
  }
}
