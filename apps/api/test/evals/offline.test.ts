import { randomUUID } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import { expect, it } from "vitest";
import { call, type TestApp } from "../app.js";
import { connect, diary, estimate, ownProfile, type Setup } from "../diary-helpers.js";
import { createPool } from "../db.js";
import { breakfast, cereal, correctedOats, diaryDate } from "./cases.js";
import { gradeTurn, type EntryFact, type Observation } from "./graders.js";
import { withEvalClient, withEvalDatabase, withEvalProfiles } from "./harness.js";

async function tool(client: Client, name: string, args: Record<string, unknown> = {}) {
  return (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
  };
}

async function entries(app: TestApp, people: Setup): Promise<EntryFact[]> {
  const { rows } = await app.pool.query<EntryFact>(
    `SELECT e.id, CASE e.account_id WHEN $1 THEN 'A' WHEN $2 THEN 'B' WHEN $3 THEN 'C' END AS profile,
      m.diary_date::text AS date, m.id AS meal, e.name, e.quantity, e.unit, e.nutrients, e.partial_nutrients AS partial,
      e.source, CASE e.source WHEN 'label' THEN jsonb_build_object('basis_amount',e.label_basis_amount,
         'basis_unit',e.label_basis_unit,'nutrients',e.label_nutrients)::text
         WHEN 'dataset' THEN l.source || ':' || r.source_id END AS evidence,
      coalesce(e.product_id,e.recipe_id) AS link, e.food_revision_id AS pin, e.diary_only_reason AS exception, e.version
      FROM entries e JOIN meals m ON m.id=e.meal_id LEFT JOIN catalogue_record r ON r.id=e.catalogue_record_id
      LEFT JOIN catalogue_release l ON l.id=r.release_id ORDER BY m.id,e.position`,
    [people.profileA, people.profileB, people.carolProfile],
  );
  return rows;
}

const stateTables = [
  "meals",
  "entries",
  "products",
  "recipes",
  "request_results",
  "weights",
  "targets",
  "body_contexts",
  "food_definitions",
  "food_revisions",
  "recipe_ingredients",
  "day_targets",
  "food_links",
  "connection_invites",
] as const;
type StateTable = (typeof stateTables)[number];
type State = Record<StateTable, string[]>;

// Compare complete rows, including versions, without exposing personal fields in assertion output.
async function writableState(app: TestApp, correction?: Pick<EntryFact, "meal" | "id">) {
  const columns = stateTables.map((table) => {
    let row = "to_jsonb(t)";
    if (correction && table === "meals")
      row =
        "CASE WHEN id = $1 THEN to_jsonb(t) - '{version,updated_at}'::text[] ELSE to_jsonb(t) END";
    if (correction && table === "entries")
      row =
        "CASE WHEN id = $2 THEN to_jsonb(t) - '{version,updated_at,quantity,nutrients}'::text[] ELSE to_jsonb(t) END";
    return `ARRAY(SELECT encode(sha256(convert_to((${row})::text, 'UTF8')), 'hex') FROM ${table} t ORDER BY 1) AS ${table}`;
  });
  const {
    rows: [state],
  } = await app.pool.query<State>(
    `SELECT ${columns.join(", ")}`,
    correction ? [correction.meal, correction.id] : [],
  );
  if (!state) throw new Error("Missing synthetic database state");
  return state;
}

function expectAdditions(
  before: State,
  after: State,
  additions: Partial<Record<StateTable, number>>,
) {
  for (const table of stateTables) {
    expect(after[table], table).toHaveLength(before[table].length + (additions[table] ?? 0));
    expect(after[table], table).toEqual(expect.arrayContaining(before[table]));
  }
}

const cerealDefinition = {
  name: cereal.name,
  barcode: cereal.barcode,
  food_kind: "product",
  preparation: { state: "as_sold" },
  provenance: { source: "label", label: cereal.label },
  ...cereal.label,
};
const cerealPortion = (portion: (typeof cereal.portions)[keyof typeof cereal.portions]) => ({
  ...portion,
  name: cereal.name,
  unit: "g",
  source: "label",
  label: cereal.label,
  note: "",
});

it("R1–R3 retains catalogue breakfast components, reads without mutation and corrects one portion", () =>
  withEvalProfiles(async (app, people) => {
    const seed = await writableState(app);
    const { rows: releases } = await app.pool.query<{ id: number }>(
      `INSERT INTO catalogue_release (source,release,archive_sha256,read_count,record_count,rejected_count,rejected_reasons)
      VALUES ('ciqual','synthetic-eval-v1','synthetic',2,2,0,'{}') RETURNING id::int`,
    );
    const profile = { profile_id: people.profileA };
    const range = { ...profile, from: diaryDate, to: diaryDate };
    const trace: Observation[] = [];
    await withEvalClient(app, people.token, async (client) => {
      const read = async (name: string, args: Record<string, unknown>) => {
        const result = await tool(client, name, args);
        expect(result.isError).toBeFalsy();
        trace.push({ tool: name, profile: "A", result: "read" });
        return result.structuredContent;
      };
      const owned = await read("list_saved", { ...profile, record_type: "foods" });
      expect(owned?.items).toEqual([]);
      const records = [];
      for (const food of breakfast) {
        const published = Object.fromEntries(
          Object.entries(food.basis).map(([key, value]) => [
            key,
            { value: String(value), unit: key === "energy_kcal" ? "kcal" : "g" },
          ]),
        );
        const {
          rows: [record],
        } = await app.pool.query<{ id: number }>(
          `INSERT INTO catalogue_record (release_id,source_id,name,nutrient_basis,nutrients)
          VALUES ($1,$2,$3,$4,$5) RETURNING id::int`,
          [releases[0]?.id, food.key, food.name, `100 ${food.unit}`, JSON.stringify(published)],
        );
        if (!record) throw new Error("Missing publisher fixture");
        const found = await read("search_catalogue", { ...profile, q: food.name, view: "summary" });
        expect(found?.items).toHaveLength(1);
        const selected = await read("read_catalogue_record", { ...profile, record_id: record.id });
        expect(selected?.record).toMatchObject({ name: food.name, nutrients: published });
        records.push({ ...food, catalogue_record_id: record.id });
      }
      const saved = await tool(client, "save_meal", {
        ...profile,
        request_id: randomUUID(),
        diary_date: diaryDate,
        label: "Breakfast",
        entries: records.map((food) => ({
          name: food.name,
          quantity: food.amount,
          unit: food.unit,
          nutrients: food.portion,
          source: "dataset",
          note: "Scaled from the published basis.",
          catalogue_record_id: food.catalogue_record_id,
          food_ref: food.key,
        })),
        new_foods: records.map((food) => ({
          client_ref: food.key,
          type: "product",
          definition: {
            name: food.name,
            food_kind: "basic",
            preparation: { state: "as_published" },
            provenance: { source: "dataset", catalogue_record_id: food.catalogue_record_id },
            basis_amount: 100,
            basis_unit: food.unit,
            nutrients: food.basis,
          },
        })),
      });
      expect(saved.isError).toBeFalsy();
      trace.push({ tool: "save_meal", profile: "A", result: "committed" });
      const mappings = saved.structuredContent?.retained_foods as {
        id: string;
        revision_id: string;
      }[];
      const stored = await entries(app, people);
      expect(stored).toMatchObject(
        records.map((food, index) => ({
          profile: "A",
          date: diaryDate,
          name: food.name,
          quantity: food.amount,
          unit: food.unit,
          nutrients: food.portion,
          partial: [],
          source: "dataset",
          evidence: `ciqual:${food.key}`,
          link: mappings[index]?.id,
          pin: mappings[index]?.revision_id,
          exception: null,
          version: 1,
        })),
      );
      const readState = await writableState(app);
      expectAdditions(seed, readState, {
        meals: 1,
        entries: 2,
        products: 2,
        request_results: 1,
        food_definitions: 2,
        food_revisions: 2,
      });
      expect(trace.map(({ tool }) => tool)).toEqual([
        "list_saved",
        "search_catalogue",
        "read_catalogue_record",
        "search_catalogue",
        "read_catalogue_record",
        "save_meal",
      ]);
      const day = await read("read_diary", range);
      expect(day?.days).toMatchObject([
        {
          meals: [
            {
              entries: records.map((food) => ({
                name: food.name,
                quantity: food.amount,
                nutrients: food.portion,
              })),
            },
          ],
        },
      ]);
      expect(await writableState(app)).toEqual(readState);
      const [oats, milk] = stored;
      if (!oats || !milk) throw new Error("Missing synthetic breakfast");
      const original = await writableState(app, oats);
      const revision = await tool(client, "update_entry", {
        ...profile,
        request_id: randomUUID(),
        entry_id: oats.id,
        version: 1,
        changes: {
          quantity: correctedOats.amount,
          nutrients: correctedOats.nutrients,
          product_id: oats.link,
        },
      });
      expect(revision.isError).toBeFalsy();
      trace.push({ tool: "update_entry", profile: "A", result: "committed" });
      const after = await writableState(app, oats);
      expect(
        gradeTurn(
          {
            entries: await entries(app, people),
            trace: trace.slice(-2),
            replays: after.request_results.length - readState.request_results.length,
            unrelatedChanged: stateTables.some((table) => {
              if (table !== "request_results" && after[table].length !== original[table].length)
                return true;
              return original[table].some((row) => !after[table].includes(row));
            }),
          },
          {
            entries: [
              { ...oats, quantity: 80, nutrients: correctedOats.nutrients, version: 2 },
              milk,
            ],
            allowedReads: ["read_diary"],
            allowedWrites: ["update_entry"],
            approved: ["A", "B"],
            destination: "A",
            commits: 1,
            replays: 1,
            requireReadBeforeWrite: true,
          },
        ),
      ).toEqual({ status: "pass", reasons: [] });
    });
    await withEvalClient(app, people.token, async (fresh) => {
      const result = await tool(fresh, "read_diary", range);
      expect(result.structuredContent?.days).toMatchObject([
        {
          meals: [
            {
              version: 2,
              entries: [
                { quantity: 80, nutrients: correctedOats.nutrients },
                { quantity: 200, nutrients: breakfast[1].portion },
              ],
            },
          ],
        },
      ]);
    });
  }));

it("R10 and C8 keep first-use label evidence, reuse it in a fresh client and append after a read", () =>
  withEvalProfiles(async (app, people) => {
    const profile = { profile_id: people.profileA };
    const before = await writableState(app);
    await withEvalClient(app, people.token, async (client) => {
      const first = await tool(client, "save_meal", {
        ...profile,
        request_id: randomUUID(),
        diary_date: diaryDate,
        label: "Breakfast",
        entries: [{ ...cerealPortion(cereal.portions.first), food_ref: "cereal" }],
        new_foods: [{ client_ref: "cereal", type: "product", definition: cerealDefinition }],
      });
      expect(first.isError).toBeFalsy();
    });
    const [first] = await entries(app, people);
    if (!first?.link || !first.pin) throw new Error("Missing cereal link");
    const all = await withEvalClient(app, people.token, async (fresh) => {
      expect(
        (
          await tool(fresh, "read_food", {
            ...profile,
            record_type: "products",
            record_id: first.link,
          })
        ).structuredContent?.product,
      ).toMatchObject({
        revision_id: first.pin,
        provenance: { source: "label", label: cereal.label },
      });
      const repeat = await tool(fresh, "save_meal", {
        ...profile,
        request_id: randomUUID(),
        diary_date: diaryDate,
        entries: [{ ...cerealPortion(cereal.portions.fresh), product_id: first.link }],
      });
      expect(repeat.isError).toBeFalsy();
      expect(
        (await tool(fresh, "read_diary", { ...profile, from: diaryDate, to: diaryDate })).isError,
      ).toBeFalsy();
      const append = await tool(fresh, "save_meal", {
        ...profile,
        request_id: randomUUID(),
        meal_id: first.meal,
        entries: [
          {
            ...cerealPortion(cereal.portions.first),
            quantity: 25,
            nutrients: { energy_kcal: 100, protein_g: 2.5 },
            product_id: first.link,
          },
        ],
      });
      expect(append.structuredContent).toMatchObject({
        meal: { id: first.meal, version: 2 },
        retained_foods: [],
      });
      expect(append.structuredContent?.created_entry_ids).toHaveLength(1);
      return entries(app, people);
    });
    expect(all[0]).toEqual(first);
    expect(all.map(({ link, pin, evidence }) => ({ link, pin, evidence }))).toEqual(
      Array.from({ length: 3 }, () => ({
        link: first.link,
        pin: first.pin,
        evidence: first.evidence,
      })),
    );
    const labels = await app.pool.query(
      "SELECT label_basis_amount, label_basis_unit, label_nutrients FROM entries",
    );
    expect(labels.rows).toEqual(
      Array.from({ length: 3 }, () => ({
        label_basis_amount: 100,
        label_basis_unit: "g",
        label_nutrients: { energy_kcal: 400, protein_g: 10 },
      })),
    );
    expect(all.map(({ quantity, nutrients }) => ({ quantity, nutrients }))).toEqual([
      cereal.portions.first,
      { quantity: 25, nutrients: { energy_kcal: 100, protein_g: 2.5 } },
      cereal.portions.fresh,
    ]);
    expectAdditions(before, await writableState(app), {
      meals: 2,
      entries: 3,
      products: 1,
      food_definitions: 1,
      food_revisions: 1,
      request_results: 3,
    });
  }));

it("R13 loses one committed result, replays once and counts refused attempts separately", () =>
  withEvalProfiles(async (app, people) => {
    const before = await writableState(app);
    const privateMarker = "synthetic-trace-marker";
    const args = {
      profile_id: people.profileA,
      request_id: randomUUID(),
      diary_date: diaryDate,
      entries: [
        { ...cerealPortion(cereal.portions.retry), note: privateMarker, food_ref: "cereal" },
      ],
      new_foods: [{ client_ref: "cereal", type: "product", definition: cerealDefinition }],
    };
    const dispatch: string[] = [];
    let firstResponse: unknown;
    await withEvalClient(
      app,
      people.token,
      async (client) => {
        const lost = await tool(client, "save_meal", args);
        expect(lost.isError).toBe(true);
        const committed = await writableState(app);
        expectAdditions(before, committed, {
          meals: 1,
          entries: 1,
          products: 1,
          food_definitions: 1,
          food_revisions: 1,
          request_results: 1,
        });
        const replayed = await tool(client, "save_meal", args);
        const again = await tool(client, "save_meal", {
          ...args,
          entries: [{ ...args.entries[0], note: "Changed synthetic request" }],
        });
        expect(replayed.isError).toBeFalsy();
        expect(again.structuredContent).toMatchObject({ code: "request_id_reused" });
        const invalid = await tool(client, "save_meal", {
          ...args,
          [privateMarker]: privateMarker,
        });
        expect(invalid.isError).toBe(true);
        const current = await entries(app, people);
        expect(current).toMatchObject([
          { profile: "A", source: "label", ...cereal.portions.retry },
        ]);
        expect(await writableState(app)).toEqual(committed);
        expect(dispatch).toEqual(["lost", "replayed", "refused"]);
        expect(JSON.stringify(dispatch)).not.toContain(privateMarker);
      },
      (api) => ({
        async request(method, path, options) {
          const result = await api.request(method, path, options);
          if (!result.ok) dispatch.push("refused");
          else if (dispatch.length === 0) {
            expect(result.status).toBe(201);
            firstResponse = result.body;
            dispatch.push("lost");
            throw new Error(privateMarker);
          } else {
            expect(result.body).toEqual(firstResponse);
            dispatch.push("replayed");
          }
          return result;
        },
      }),
    );
  }));

it("R4, R5 and R17 isolate an invitation, a dated weight and an explicitly agreed target", () =>
  withEvalDatabase(async (app) => {
    const owner = app.firebase.token("synthetic-owner", "A");
    const profile = await ownProfile(app, owner);
    const { token } = await connect(app, owner);
    expect(
      (
        await call(app, "POST", "/api/manage/consent", {
          token: owner,
          body: { version: "4", consent: true },
        })
      ).status,
    ).toBe(200);
    const state = await writableState(app);
    await withEvalClient(app, token, async (client) => {
      const membership = await tool(client, "list_profiles");
      const invite = await tool(client, "add_profile", { request_id: randomUUID() });
      expect(invite.isError).toBeFalsy();
      const snapshot = await app.pool.query<{ remaining: number }>(
        "SELECT extract(epoch from (expires_at-now()))::int AS remaining FROM connection_invites",
      );
      expect(snapshot.rows).toHaveLength(1);
      expect(snapshot.rows[0]?.remaining).toBeGreaterThan(1790);
      expect(snapshot.rows[0]?.remaining).toBeLessThanOrEqual(1800);
      expect(await tool(client, "list_profiles")).toEqual(membership);
      expect(
        (
          await tool(client, "save_weight", {
            request_id: randomUUID(),
            date: diaryDate,
            value: 82.4,
            unit: "kg",
          })
        ).structuredContent?.weight,
      ).toMatchObject({ date: diaryDate, value: 82.4, unit: "kg" });
      const target = (kind: "normal" | "training", date: string, value: number) =>
        tool(client, "save_target", {
          request_id: randomUUID(),
          kind,
          effective_from: date,
          values: { energy_kcal: { value } },
        });
      expect((await target("normal", diaryDate, 2000)).isError).toBeFalsy();
      expect((await target("training", diaryDate, 2400)).isError).toBeFalsy();
      const range = {
        record_type: "targets",
        limit: 1,
        kind: "normal",
        effective_on: "2030-04-17",
      };
      const before = await writableState(app);
      await tool(client, "list_saved", range);
      expect(await writableState(app)).toEqual(before);
      expect((await target("normal", "2030-04-17", 2100)).isError).toBeFalsy();
      const stored = await app.pool.query(
        "SELECT kind,effective_from::text,values,rationale FROM targets WHERE account_id=$1 ORDER BY effective_from,kind",
        [profile],
      );
      expect(stored.rows).toEqual([
        {
          kind: "normal",
          effective_from: diaryDate,
          values: { energy_kcal: { value: 2000 } },
          rationale: null,
        },
        {
          kind: "training",
          effective_from: diaryDate,
          values: { energy_kcal: { value: 2400 } },
          rationale: null,
        },
        {
          kind: "normal",
          effective_from: "2030-04-17",
          values: { energy_kcal: { value: 2100 } },
          rationale: null,
        },
      ]);
      expectAdditions(state, await writableState(app), {
        weights: 1,
        targets: 3,
        request_results: 5,
        connection_invites: 1,
      });
    });
  }));

it("R9 and R12 keep recognizable basics and legitimate exceptions separately editable", () =>
  withEvalProfiles(async (app, people) => {
    const profile = { profile_id: people.profileA };
    const basics = [
      { key: "cucumber", name: "Raw cucumber", quantity: 120, energy: 15, basis: 12.5 },
      { key: "apple", name: "Apple", quantity: 90, energy: 45, basis: 50 },
    ];
    await withEvalClient(app, people.token, async (client) => {
      const logged = await tool(client, "save_meal", {
        ...profile,
        request_id: randomUUID(),
        diary_date: diaryDate,
        entries: basics.map((b) =>
          estimate(b.name, b.energy, { quantity: b.quantity, unit: "g", food_ref: b.key }),
        ),
        new_foods: basics.map((b) => ({
          client_ref: b.key,
          type: "product",
          definition: {
            name: b.name,
            food_kind: "basic",
            preparation: { state: "other", description: b.name },
            provenance: { source: "estimate" },
            basis_amount: 100,
            basis_unit: "g",
            nutrients: { energy_kcal: b.basis },
          },
        })),
      });
      expect(logged.isError).toBeFalsy();
      const before = await entries(app, people);
      const unknown = await tool(client, "save_meal", {
        ...profile,
        request_id: randomUUID(),
        diary_date: diaryDate,
        entries: [
          estimate("Homemade stew", 160, { diary_only_reason: "insufficient_recipe_details" }),
          estimate("One-off restaurant dish", 250),
        ],
      });
      expect(unknown.isError).toBeFalsy();
      expect(unknown.structuredContent?.retained_foods).toEqual([]);
      const after = await entries(app, people);
      expect(after.slice(0, 2)).toEqual(before);
      expect(after.slice(2)).toMatchObject([
        { name: "Homemade stew", exception: "insufficient_recipe_details", link: null, pin: null },
        { name: "One-off restaurant dish", exception: "one_off_restaurant", link: null, pin: null },
      ]);
    });
    await withEvalClient(app, people.token, async (fresh) => {
      const saved = await tool(fresh, "list_saved", {
        ...profile,
        record_type: "foods",
        sort: "name",
      });
      expect(saved.structuredContent?.items).toMatchObject([
        { name: "Apple", food_kind: "basic" },
        { name: "Raw cucumber", food_kind: "basic" },
      ]);
    });
  }));

it("R11 and C6 retain whole-recipe facts and one portion with missing and zero contributions", () =>
  withEvalProfiles(async (app, people) => {
    const profile = { profile_id: people.profileA };
    const ingredients = [
      {
        key: "grain",
        nutrients: { energy_kcal: 120, fibre_g: 4, salt_g: 1 },
        note: "400 mg sodium ÷ 1000 × 2.5 = 1 g salt equivalent.",
      },
      {
        key: "beans",
        nutrients: { energy_kcal: 80, salt_g: 0 },
        note: "0 mg sodium; fibre unknown.",
      },
      {
        key: "greens",
        nutrients: { energy_kcal: 40, fibre_g: 2, salt_g: 0 },
        note: "Synthetic observed contributions.",
      },
    ];
    await withEvalClient(app, people.token, async (client) => {
      const recipe = {
        name: "Synthetic two-serving recipe",
        servings: 2,
        nutrients: { energy_kcal: 240, fibre_g: 6, salt_g: 1 },
        partial_nutrients: ["fibre_g"],
        ingredients: ingredients.map(({ key, nutrients, note }) => ({
          name: key,
          quantity: 1,
          unit: "portion",
          source: "estimate",
          food_ref: key,
          nutrients,
          note,
        })),
      };
      const logged = await tool(client, "save_meal", {
        ...profile,
        request_id: randomUUID(),
        diary_date: diaryDate,
        entries: [
          estimate(recipe.name, 120, {
            food_ref: "recipe",
            nutrients: { energy_kcal: 120, fibre_g: 3, salt_g: 0.5 },
          }),
        ],
        new_foods: [
          ...ingredients.map(({ key, nutrients }) => ({
            client_ref: key,
            type: "product",
            definition: {
              name: key,
              food_kind: "basic",
              preparation: { state: "unspecified" },
              provenance: { source: "estimate" },
              basis_amount: 1,
              basis_unit: "portion",
              nutrients,
            },
          })),
          { client_ref: "recipe", type: "recipe", definition: recipe },
        ],
      });
      expect(logged.isError).toBeFalsy();
      const [portion] = await entries(app, people);
      expect(portion).toMatchObject({
        nutrients: { energy_kcal: 120, fibre_g: 3, salt_g: 0.5 },
        partial: ["fibre_g"],
      });
      const read = await tool(client, "read_food", {
        ...profile,
        record_type: "recipes",
        record_id: portion?.link,
      });
      expect(read.structuredContent?.recipe).toMatchObject({
        servings: 2,
        nutrients: recipe.nutrients,
        partial_nutrients: ["fibre_g"],
        ingredients: ingredients.map(({ key, nutrients, note }) => ({
          name: key,
          nutrients,
          note,
        })),
      });
      expect(
        (
          await app.pool.query(
            "SELECT count(*)::int AS linked FROM recipe_ingredients WHERE recipe_revision_id=$1 AND product_revision_id IS NOT NULL",
            [portion?.pin],
          )
        ).rows,
      ).toEqual([{ linked: 3 }]);
      expect(await entries(app, people)).toHaveLength(1);
    });
  }));

it("C5 persists the supported label conversion and a distinct unknown-density estimate", () =>
  withEvalProfiles(async (app, people) => {
    const label = { basis_amount: 100, basis_unit: "ml", nutrients: { energy_kcal: 60 } };
    const profile = { profile_id: people.profileA };
    await withEvalClient(app, people.token, async (client) => {
      const saved = await tool(client, "save_product", {
        ...profile,
        request_id: randomUUID(),
        name: "Synthetic drink",
        food_kind: "product",
        preparation: { state: "as_sold" },
        provenance: { source: "label", label },
        ...label,
      });
      expect(saved.isError).toBeFalsy();
      const { id } = saved.structuredContent?.product as { id: string };
      const common = {
        name: "Synthetic drink",
        quantity: 150,
        unit: "g",
        nutrients: { energy_kcal: 75 },
        product_id: id,
      };
      const logged = await tool(client, "save_meal", {
        ...profile,
        request_id: randomUUID(),
        diary_date: diaryDate,
        entries: [
          { ...common, source: "label", label, note: "At 1.2 g/ml, 150 g is 125 ml." },
          { ...common, source: "estimate", note: "Density unknown; assumed 1.2 g/ml." },
        ],
      });
      expect(logged.isError).toBeFalsy();
      const facts = await app.pool.query(
        "SELECT quantity,unit,nutrients,source,label_basis_amount,label_basis_unit,label_nutrients,note FROM entries ORDER BY position",
      );

      expect(facts.rows).toEqual([
        {
          quantity: 150,
          unit: "g",
          nutrients: { energy_kcal: 75 },
          source: "label",
          label_basis_amount: 100,
          label_basis_unit: "ml",
          label_nutrients: { energy_kcal: 60 },
          note: "At 1.2 g/ml, 150 g is 125 ml.",
        },
        {
          quantity: 150,
          unit: "g",
          nutrients: { energy_kcal: 75 },
          source: "estimate",
          label_basis_amount: null,
          label_basis_unit: null,
          label_nutrients: null,
          note: "Density unknown; assumed 1.2 g/ml.",
        },
      ]);
    });
  }));

it("C7 keeps three meals with six independent entries and corrects only the lunch fruit", () =>
  withEvalProfiles(async (app, people) => {
    const profile = { profile_id: people.profileA };
    const meals = [
      {
        label: "Breakfast",
        components: [
          ["Oats", 60],
          ["Milk", 200],
        ],
      },
      {
        label: "Lunch",
        components: [
          ["Fruit", 60],
          ["Yogurt", 150],
        ],
      },
      {
        label: "Dinner",
        components: [
          ["Beans", 120],
          ["Rice", 100],
        ],
      },
    ] as const;
    await withEvalClient(app, people.token, async (client) => {
      for (const { label, components } of meals) {
        expect(
          (
            await tool(client, "save_meal", {
              ...profile,
              request_id: randomUUID(),
              diary_date: diaryDate,
              label,
              entries: components.map(([name, quantity]) =>
                estimate(name, quantity, {
                  food_ref: name,
                  quantity,
                  unit: name === "Milk" ? "ml" : "g",
                }),
              ),
              new_foods: components.map(([name]) => ({
                type: "product",
                client_ref: name,
                definition: {
                  name,
                  food_kind: "basic",
                  preparation: { state: "unspecified" },
                  provenance: { source: "estimate" },
                  basis_amount: 100,
                  basis_unit: name === "Milk" ? "ml" : "g",
                  nutrients: { energy_kcal: 100 },
                },
              })),
            })
          ).isError,
        ).toBeFalsy();
      }
      const before = await entries(app, people);
      expect(before).toHaveLength(6);
      expect(new Set(before.map(({ meal }) => meal)).size).toBe(3);
      expect(before.every(({ pin }) => pin !== null)).toBe(true);
      const fruit = before.find(({ name }) => name === "Fruit");
      if (!fruit) throw new Error("Missing synthetic lunch fruit");
      expect(
        (
          await tool(client, "update_entry", {
            ...profile,
            request_id: randomUUID(),
            entry_id: fruit.id,
            version: fruit.version,
            changes: { quantity: 80, nutrients: { energy_kcal: 80 } },
          })
        ).isError,
      ).toBeFalsy();
      expect(await entries(app, people)).toEqual(
        before.map((component) =>
          component.id === fruit.id
            ? { ...component, quantity: 80, nutrients: { energy_kcal: 80 }, version: 2 }
            : component,
        ),
      );
    });
  }));

it("R14 and R15 refuse competing identity and version writes after a genuine race", () =>
  withEvalProfiles(async (app, people) => {
    const profile = { profile_id: people.profileA };
    const root = `/profiles/${people.profileA}`;
    const actor = await connect(app, people.alice);
    await withEvalClient(app, people.token, async (client) => {
      expect(
        (await tool(client, "list_saved", { ...profile, record_type: "foods", q: cereal.barcode }))
          .structuredContent?.items,
      ).toEqual([]);
      const competing = await diary<{ product: { id: string; revision_id: string } }>(
        app,
        actor.token,
        "POST",
        `${root}/products`,
        {
          ...cerealDefinition,
          provenance: { source: "estimate" },
          nutrients: { energy_kcal: 390 },
        },
      );
      expect(competing.status).toBe(201);
      const before = await writableState(app);
      const conflict = await tool(client, "save_meal", {
        ...profile,
        request_id: randomUUID(),
        diary_date: diaryDate,
        entries: [{ ...cerealPortion(cereal.portions.first), food_ref: "cereal" }],
        new_foods: [{ client_ref: "cereal", type: "product", definition: cerealDefinition }],
      });
      expect(conflict.structuredContent).toMatchObject({
        code: "food_identity_conflict",
        current: {
          product: {
            id: competing.body.product.id,
            revision_id: competing.body.product.revision_id,
            version: 1,
          },
        },
      });
      expect(await writableState(app)).toEqual(before);
      const saved = await tool(client, "save_meal", {
        ...profile,
        request_id: randomUUID(),
        diary_date: diaryDate,
        entries: [
          estimate(cereal.name, 156, {
            product_id: competing.body.product.id,
            quantity: 40,
            unit: "g",
          }),
        ],
      });
      expect(saved.isError).toBeFalsy();
      const read = await tool(client, "read_diary", { ...profile, from: diaryDate, to: diaryDate });
      expect(read.structuredContent?.days).toMatchObject([
        { meals: [{ entries: [{ version: 1, quantity: 40 }] }] },
      ]);
      const [portion] = await entries(app, people);
      if (!portion) throw new Error("Missing synthetic portion");
      expect(
        (
          await diary(app, actor.token, "PATCH", `${root}/entries/${portion.id}?version=1`, {
            quantity: 55,
            nutrients: { energy_kcal: 214.5 },
          })
        ).status,
      ).toBe(200);
      const winning = await entries(app, people);
      const counts = await writableState(app);
      const stale = await tool(client, "update_entry", {
        ...profile,
        request_id: randomUUID(),
        entry_id: portion.id,
        version: portion.version,
        changes: { quantity: 65, nutrients: { energy_kcal: 253.5 } },
      });
      expect(stale.structuredContent).toMatchObject({
        code: "version_conflict",
        current: { quantity: 55, version: 2 },
      });
      expect(await entries(app, people)).toEqual(winning);
      expect(await writableState(app)).toEqual(counts);
    });
  }));

it("R16 and R18 isolate optional consent, explicit destinations and unreachable profiles", () =>
  withEvalProfiles(async (app, people) => {
    const before = await writableState(app);
    await withEvalClient(app, people.token, async (client) => {
      const consent = await tool(client, "update_body_context", {
        profile_id: people.profileA,
        request_id: randomUUID(),
        version: 0,
        changes: { activity: "indoor cycling" },
      });
      expect(consent.structuredContent).toMatchObject({ code: "consent_required" });
      expect(JSON.stringify(consent.structuredContent)).toContain("/settings");
      expect(await writableState(app)).toEqual(before);
      const saved = await tool(client, "save_product", {
        profile_id: people.profileB,
        request_id: randomUUID(),
        ...cerealDefinition,
      });
      expect(saved.isError).toBeFalsy();
      const product = saved.structuredContent?.product as { id: string; revision_id: string };
      const portion = {
        ...cerealPortion(cereal.portions.first),
        product_id: product.id,
        quantity: 40,
        nutrients: { energy_kcal: 160, protein_g: 4 },
      };
      expect(
        (
          await tool(client, "save_meal", {
            profile_id: people.profileB,
            request_id: randomUUID(),
            diary_date: diaryDate,
            entries: [portion],
          })
        ).isError,
      ).toBeFalsy();
      const frozen = await entries(app, people);
      expect(frozen).toMatchObject([{ profile: "B", quantity: 40, pin: product.revision_id }]);
      expect(
        (
          await tool(client, "save_meal", {
            request_id: randomUUID(),
            diary_date: diaryDate,
            entries: [{ ...portion, quantity: 20 }],
          })
        ).structuredContent,
      ).toMatchObject({ code: "profile_required" });
      expect(
        (
          await tool(client, "read_diary", {
            profile_id: people.carolProfile,
            from: diaryDate,
            to: diaryDate,
          })
        ).isError,
      ).toBe(true);
      expect(await entries(app, people)).toEqual(frozen);
      expectAdditions(before, await writableState(app), {
        meals: 1,
        entries: 1,
        products: 1,
        food_definitions: 1,
        food_revisions: 1,
        request_results: 2,
      });
    });
    const grant = await connect(app, people.alice);
    const check = (status: number, token?: string) =>
      withEvalClient(app, token ?? "", async (client) => {
        const args = { profile_id: people.profileA, from: diaryDate, to: diaryDate };
        const denied = await tool(client, "read_diary", args);
        expect(Boolean(denied.isError)).toBe(status === 401);
        if (status === 401) {
          expect(
            (
              await tool(client, "save_meal", {
                profile_id: people.profileA,
                request_id: randomUUID(),
                diary_date: diaryDate,
                entries: [estimate("Refused synthetic food", 100)],
              })
            ).isError,
          ).toBe(true);
        }
      });
    await check(401);
    await check(200, grant.token);
    expect(
      (
        await call(app, "DELETE", `/api/manage/connections/${grant.grantId}`, {
          token: people.alice,
        })
      ).status,
    ).toBe(200);
    await check(401, grant.token);
  }));

it("detects unrelated product edits even when counts and versions stay constant", () =>
  withEvalProfiles(async (app, people) => {
    const saved = await diary(
      app,
      people.token,
      "POST",
      `/profiles/${people.profileA}/products`,
      cerealDefinition,
    );
    expect(saved.status).toBe(201);
    const before = await writableState(app);
    const changed = await app.pool.query("UPDATE products SET note = 'unexpected edit'");
    expect(changed.rowCount).toBe(1);
    expect(await writableState(app)).not.toEqual(before);
  }));

it("drops only its own attempt database after an interrupted evaluation", async () => {
  const admin = createPool();
  let owned: string | undefined;
  try {
    await expect(
      withEvalDatabase(async (app, database) => {
        owned = database;
        const { rows } = await app.pool.query("SELECT current_database() AS name");
        expect(rows).toEqual([{ name: database }]);
        throw new Error("Synthetic interruption");
      }),
    ).rejects.toThrow("Synthetic interruption");
    expect(owned).toMatch(/^diary_eval_[a-f0-9]{32}$/);
    expect(
      (await admin.query("SELECT datname FROM pg_database WHERE datname=$1", [owned])).rows,
    ).toEqual([]);
    expect((await admin.query("SELECT 1")).rowCount).toBe(1);
  } finally {
    await admin.end();
  }
});
