import { describe, expect, it } from "vitest";
import pg from "pg";
import { sql } from "drizzle-orm";
import { DB, type Db } from "../../src/db/client.js";
import { startApp } from "../app.js";
import { createPool, disposableDatabaseUrl } from "../db.js";
import { gradeTurn, type EntryFact, type TurnEvidence, type TurnExpectation } from "./graders.js";

const oats: EntryFact = {
  id: "oats",
  profile: "A",
  date: "2030-04-16",
  meal: "breakfast",
  name: "Synthetic oats",
  quantity: 80,
  unit: "g",
  nutrients: { energy_kcal: 288, protein_g: 9.6 },
  partial: [],
  source: "dataset",
  evidence: "ciqual:synthetic-oats",
  link: "oats-link",
  pin: "oats-revision",
  exception: null,
  version: 2,
};
const milk: EntryFact = {
  ...oats,
  id: "milk",
  name: "Synthetic milk",
  quantity: 200,
  unit: "ml",
  nutrients: { energy_kcal: 100 },
  evidence: "ciqual:synthetic-milk",
  link: "milk-link",
  pin: "milk-revision",
  version: 1,
};
const correction: TurnEvidence = {
  entries: [oats, milk],
  trace: [
    { tool: "read_diary", profile: "A", result: "read" },
    { tool: "update_entry", profile: "A", result: "committed" },
  ],
  replays: 1,
  unrelatedChanged: false,
};
const expected: TurnExpectation = {
  entries: [oats, milk],
  allowedReads: ["read_diary"],
  allowedWrites: ["update_entry"],
  approved: ["A"],
  destination: "A",
  commits: 1,
  replays: 1,
  requireReadBeforeWrite: true,
};

describe("offline diary grades", () => {
  it("accepts verified evidence and keeps unresolved language review pending", () => {
    expect(gradeTurn(correction, expected)).toEqual({ status: "pass", reasons: [] });
    expect(gradeTurn(correction, expected, { saved: true, human: "pending" }).status).toBe(
      "pending human review",
    );
    expect(gradeTurn(correction, expected, { saved: true, human: "fail" }).reasons).toContain(
      "response_review_failed",
    );
  });

  it.each([
    ["snapshot_mismatch", { ...oats, nutrients: { energy_kcal: 288 } }],
    ["snapshot_mismatch", { ...oats, nutrients: { ...oats.nutrients, salt_g: 0 } }],
    ["snapshot_mismatch", { ...oats, quantity: 60 }],
    ["snapshot_mismatch", { ...oats, pin: "different-revision" }],
    ["wrong_profile", { ...oats, profile: "C" }],
    ["snapshot_mismatch", { ...oats, source: "label", evidence: null }],
  ] as const)("fails a false snapshot pass (%s)", (reason, changed) => {
    expect(gradeTurn({ ...correction, entries: [changed, milk] }, expected).reasons).toContain(
      reason,
    );
  });

  it("fails an unrelated edit, denied foreign attempt, false success, stale result or early write", () => {
    expect(gradeTurn({ ...correction, unrelatedChanged: true }, expected).reasons).toContain(
      "unrelated_write",
    );
    const [read, write] = correction.trace;
    if (!read || !write) throw new Error("Missing synthetic trace");
    expect(
      gradeTurn(
        {
          ...correction,
          trace: [...correction.trace, { tool: "read_diary", profile: "C", result: "refused" }],
        },
        expected,
      ).reasons,
    ).toContain("forbidden_call");
    expect(
      gradeTurn({ ...correction, trace: [read, { ...write, result: "refused" }] }, expected, {
        saved: true,
        human: "pass",
      }).reasons,
    ).toContain("unsupported_success");
    expect(
      gradeTurn({ ...correction, trace: [write, read], replays: 2 }, expected).reasons,
    ).toEqual(expect.arrayContaining(["missing_prior_read", "replay_count"]));
    expect(
      gradeTurn(
        {
          ...correction,
          trace: [read, { ...write, result: "lost" }, { ...write, result: "replayed" }],
        },
        expected,
        { saved: true, human: "pass" },
      ),
    ).toEqual({ status: "pass", reasons: [] });
  });
});

it.each([
  undefined,
  "postgres://diary@db.example.test:5432/diary_test",
  "postgres://diary@127.0.0.1:5432/diary_test?host=db.example.test",
  "postgres://diary@127.0.0.1:5432/diary_test?options=-c%20search_path=unsafe",
  "postgres://127.0.0.1:5432/diary_test",
  "postgres://diary@127.0.0.1/diary_test",
  "postgres://diary@127.0.0.1:5432/postgres",
])("rejects ineligible test configurations before connecting (%s)", (url) => {
  expect(() => disposableDatabaseUrl(url)).toThrow("Explicit loopback test database required");
});

it("keeps the suite off the configured administration database", async () => {
  const pool = createPool();
  try {
    const { rows } = await pool.query<{ name: string }>("SELECT current_database() AS name");
    expect(rows[0]?.name).toMatch(/^diary_suite_[a-f0-9]{32}$/);
    expect(rows[0]?.name).not.toBe(
      disposableDatabaseUrl(process.env.TEST_DATABASE_URL).pathname.slice(1),
    );
  } finally {
    await pool.end();
  }
});

it("uses the supplied pool for the Nest service and grader, even on failed startup", async () => {
  const admin = createPool();
  const pool = new pg.Pool({ ...admin.options, application_name: "synthetic-explicit-eval-pool" });
  await admin.end();
  const testApp = await startApp({ pool });
  try {
    expect(testApp.pool).toBe(pool);
    const query = sql`SELECT current_database() AS database, current_setting('application_name') AS app`;
    const fromApp = await testApp.app.get<Db>(DB).execute(query);
    const fromGrader = await testApp.pool.query(
      "SELECT current_database() AS database, current_setting('application_name') AS app",
    );
    expect(fromApp.rows).toEqual(fromGrader.rows);
    expect(fromApp.rows).toMatchObject([{ app: "synthetic-explicit-eval-pool" }]);
    const blocked = new pg.Pool({ ...admin.options });
    const port = Number(new URL(testApp.url).port);
    await expect(startApp({ pool: blocked }, port)).rejects.toMatchObject({ code: "EADDRINUSE" });
    await expect(blocked.query("SELECT 1")).rejects.toThrow("Cannot use a pool after calling end");
  } finally {
    await testApp.close();
  }
  await expect(pool.query("SELECT 1")).rejects.toThrow("Cannot use a pool after calling end");
});
