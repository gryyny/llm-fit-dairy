import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cursorBinding, encodeCursor } from "../src/paging.js";
import { call, startApp, type TestApp } from "./app.js";
import { diary, estimate, setupProfiles, legacyProduct, type Setup } from "./diary-helpers.js";

let t: TestApp;
let s: Setup;
beforeAll(async () => {
  t = await startApp();
  s = await setupProfiles(t);
});
afterAll(() => t.close());
interface Food {
  id: string;
  type: "product" | "recipe";
  name: string;
  food_kind: string | null;
  last_used_at: string | null;
}
interface Page {
  items: Food[];
  next_cursor: string | null;
  complete: boolean;
}
const root = () => `/profiles/${s.profileA}`;

it("pages reordered matches under the original sort and scope, and versions only changed queries", async () => {
  const p = await setupProfiles(t);
  const root = `/profiles/${p.profileA}/foods`;
  const seed = [
    ["reordered1", "Amber rye crackers", p.profileA],
    ["reordered2", "Amber rye crackers", p.profileA],
    ["exact", "rye Amber crackers", p.profileA],
    ["punctuation", "crackers, rye Amber", p.profileA],
    ["distractor", "Amber cereal", p.profileA],
    ["translated", "пластівці Вівсяні", p.profileA],
    ["other", "Amber rye crackers B", p.profileB],
    ["foreign", "Amber rye crackers C", p.carolProfile],
  ] as const;
  const ids = new Map<string, string>();
  for (const [key, name, profile] of seed) ids.set(key, await legacyProduct(t, profile, name));
  await t.pool.query("UPDATE products SET created_at='2030-04-15' WHERE id=ANY($1::uuid[])", [
    [...ids.values()],
  ]);
  const search = (params: Record<string, string>) =>
    diary<Page>(t, p.token, "GET", `${root}?${new URLSearchParams(params).toString()}`);
  const q = "rye Amber crackers";
  const legacyCursor = (text: string, key: string, name: string) =>
    encodeCursor(
      cursorBinding(p.profileA, ["foods", [p.profileA], "personal", text, "all", "name"]),
      [name, "product", ids.get(key) ?? ""],
    );
  expect(
    (
      await search({
        q: "Amber",
        sort: "name",
        cursor: legacyCursor("Amber", "distractor", "Amber cereal"),
      })
    ).status,
  ).toBe(200);
  const old = await search({
    q,
    sort: "name",
    cursor: legacyCursor(q, "exact", "rye Amber crackers"),
  });
  expect.soft(old.status).toBe(400);

  const query = vi.spyOn(t.pool, "query");
  try {
    for (const sort of ["name", "recent"]) {
      const expected =
        sort === "recent"
          ? ["reordered1", "reordered2", "exact", "punctuation"]
          : ["reordered1", "reordered2", "punctuation", "exact"];
      for (const limit of ["1", "10", "50"]) {
        let cursor: string | null = null;
        const found: string[] = [];
        do {
          query.mockClear();
          const page = await search({ q, sort, limit, ...(cursor ? { cursor } : {}) });
          expect(page.status).toBe(200);
          expect(
            query.mock.calls.filter(([statement]) =>
              JSON.stringify(statement).includes("WITH product_uses"),
            ),
          ).toHaveLength(1);
          found.push(...page.body.items.map((row) => row.id));
          cursor = page.body.next_cursor;
        } while (cursor);
        expect.soft(found).toEqual(expected.map((key) => ids.get(key)));
      }
    }
  } finally {
    query.mockRestore();
  }
  for (const [text, expected] of [
    ["  crackers   Amber rye rye  ", ["reordered1", "reordered2", "punctuation", "exact"]],
    ["Вівсяні пластівці", ["translated"]],
  ] as const) {
    expect((await search({ q: text, sort: "name" })).body.items.map((row) => row.id)).toEqual(
      expected.map((key) => ids.get(key)),
    );
  }
  const connected = await search({ q, scope: "connection", sort: "name", limit: "1" });
  expect(connected.status).toBe(200);
  const all = await search({ q, scope: "connection", sort: "name", limit: "50" });
  expect(all.body.items.map((row) => row.id)).toEqual(
    ["reordered1", "reordered2", "other", "punctuation", "exact"].map((key) => ids.get(key)),
  );
  expect(
    (await call(t, "GET", `/api/v1${root}?q=${encodeURIComponent(q)}`, { token: p.alice })).body,
  ).toMatchObject({
    items: [
      { id: ids.get("reordered1") },
      { id: ids.get("reordered2") },
      { id: ids.get("exact") },
      { id: ids.get("punctuation") },
    ],
  });
  const connection = await t.pool.query<{ grant_id: string }>(
    "SELECT grant_id FROM connection_profiles WHERE account_id=$1",
    [p.profileB],
  );
  expect(
    (
      await call(t, "DELETE", `/api/manage/connections/${connection.rows[0]?.grant_id ?? ""}`, {
        token: p.bob,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await search({
        q,
        scope: "connection",
        sort: "name",
        cursor: connected.body.next_cursor ?? "",
      })
    ).status,
  ).toBe(400);
});

it("binds escaped terms separately and keeps the full phrase beyond twelve distinct terms", async () => {
  const p = await setupProfiles(t);
  const search = (q: string) =>
    diary<Page>(
      t,
      p.token,
      "GET",
      `/profiles/${p.profileA}/foods?${new URLSearchParams({ q, sort: "name" }).toString()}`,
    );
  const literals = await legacyProduct(t, p.profileA, "bar\\code and 20% and _plain");
  await legacyProduct(t, p.profileA, "barXcode and 200 and Xplain");
  const words = "one two three four five six seven eight nine ten eleven twelve";
  const prefix = await legacyProduct(t, p.profileA, words);
  const full = await legacyProduct(t, p.profileA, `${words} thirteen`);
  expect((await search("_plain 20% bar\\code")).body.items.map((i) => i.id)).toEqual([literals]);
  expect((await search(words.split(" ").reverse().join(" "))).body.items.map((i) => i.id)).toEqual([
    prefix,
    full,
  ]);
  expect((await search(`${words} thirteen`)).body.items.map((i) => i.id)).toEqual([full]);
  expect((await search(`thirteen ${words}`)).body.items).toEqual([]);
  const invalid = await legacyProduct(t, p.profileA, "Invalid stored code", "96385075");
  expect((await search("96385075")).body.items.map((i) => i.id)).toEqual([invalid]);
  expect((await search("38507")).body.items).toEqual([]);
});

it("continues translated-name fallback at recent ranks 18 and 28 and preserves kind fallback", async () => {
  const p = await setupProfiles(t);
  const path = `/profiles/${p.profileA}/foods`;
  const ids = [];
  for (let rank = 1; rank <= 35; rank++) {
    const name =
      rank === 18 ? "Вівсяні пластівці" : rank === 28 ? "Житні пластівці" : `Food ${rank}`;
    ids.push(await legacyProduct(t, p.profileA, name));
  }
  await t.pool.query(
    "UPDATE products p SET created_at='2030-04-16'::timestamptz - fixture.rank * interval '1 minute' FROM unnest($1::uuid[]) WITH ORDINALITY AS fixture(id,rank) WHERE p.id=fixture.id",
    [ids],
  );
  const fallback = (q: string) =>
    diary<Page & { fallback: Page & { query: Record<string, string>; reason: string } }>(
      t,
      p.token,
      "GET",
      `${path}?${new URLSearchParams({ food_kind: "product", q }).toString()}`,
    );
  const missed = await fallback("rolled oats");
  expect(missed.body).toMatchObject({ complete: true, items: [], next_cursor: null });
  const first = missed.body.fallback;
  expect(first).toMatchObject({ reason: "name_may_be_in_another_language", complete: false });
  expect(first.items.map((item) => item.id)).toEqual(ids.slice(0, 10));
  let cursor = first.next_cursor;
  const seen = first.items.map((item) => item.id);
  for (let i = 0; i < 3; i++) {
    expect(cursor).toBeTruthy();
    const page = await diary<Page>(
      t,
      p.token,
      "GET",
      `${path}?${new URLSearchParams({
        ...first.query,
        cursor: cursor ?? "",
        limit: "10",
      }).toString()}`,
    );
    expect(page.status).toBe(200);
    seen.push(...page.body.items.map((item) => item.id));
    cursor = page.body.next_cursor;
  }
  expect(cursor).toBeNull();
  expect(seen).toEqual(ids);
  expect((await fallback("Вівсяні пластівці")).body.fallback).toMatchObject({
    reason: "unclassified_or_other_kind",
    query: { q: "Вівсяні пластівці" },
    items: [{ id: ids[17] }],
  });
});

it("offers bounded legacy and translated-name candidates only from permitted profiles", async () => {
  const p = await setupProfiles(t);
  const id = await legacyProduct(t, p.profileA, "Azeite e tortitas");
  for (const q of ["Azeite", "олія"]) {
    const response = await diary<{
      items: Food[];
      fallback: { reason: string; items: Food[]; complete: boolean };
    }>(
      t,
      p.token,
      "GET",
      `/profiles/${p.profileA}/foods?food_kind=product&q=${encodeURIComponent(q)}`,
    );
    expect(response.status).toBe(200);
    expect(response.body.items).toEqual([]);
    expect(response.body.fallback).toMatchObject({
      complete: true,
      items: [{ id, food_kind: null }],
    });
    expect(response.body.fallback.reason).toBe(
      q === "Azeite" ? "unclassified_or_other_kind" : "name_may_be_in_another_language",
    );
  }
  expect(
    (await diary<{ items: Food[] }>(t, p.token, "GET", `/profiles/${p.profileB}/foods`)).body.items,
  ).toEqual([]);
  expect(
    (
      await diary<{ items: Food[] }>(
        t,
        p.token,
        "GET",
        `/profiles/${p.profileB}/foods?scope=connection`,
      )
    ).body.items,
  ).toMatchObject([{ id }]);
  expect(
    (
      await diary<{ items: Food[] }>(
        t,
        p.carolToken,
        "GET",
        `/profiles/${p.carolProfile}/foods?scope=connection`,
      )
    ).body.items,
  ).toEqual([]);
});

it("finds owned legacy barcodes and padded GTINs without inventing classification", async () => {
  const id = await legacyProduct(t, s.profileA, "Legacy identifier", "96385074", "00000096385074");
  for (const q of ["96385074", "00000096385074"]) {
    const found = await diary<Page>(t, s.token, "GET", `${root()}/foods?q=${q}`);
    expect(found.body.items).toMatchObject([{ id, food_kind: null, barcode: "96385074" }]);
    expect(
      (await diary<Page>(t, s.token, "GET", `/profiles/${s.profileB}/foods?q=${q}`)).body.items,
    ).toEqual([]);
  }
  expect(
    (await diary<Page>(t, s.token, "GET", `${root()}/foods?food_kind=unclassified&q=Legacy`)).body
      .items,
  ).toMatchObject([{ id, food_kind: null }]);
  expect(
    (
      await t.pool.query(
        "SELECT p.version,v.content->'foodKind' AS food_kind,v.content->'preparation' AS preparation,f.identity_key FROM products p JOIN food_revisions v ON v.id=p.revision_id JOIN food_definitions f ON f.id=p.food_id WHERE p.id=$1",
        [id],
      )
    ).rows,
  ).toEqual([{ version: 1, food_kind: null, preparation: null, identity_key: null }]);
  await t.pool.query("DELETE FROM products WHERE id=$1", [id]);
});

it("pages one compact library with filters, identification search, actual use and profile isolation", async () => {
  const ids: string[] = [];
  for (const [name, kind] of [
    ["Alpha", "basic"],
    ["Bravo", "product"],
    ["Charlie", "basic"],
    ["Delta", "product"],
  ]) {
    const saved = await diary<{ product: { id: string } }>(
      t,
      s.token,
      "POST",
      `${root()}/products`,
      {
        name,
        food_kind: kind,
        brand: "Synthetic",
        variant: name === "Bravo" ? "vanilla" : null,
        recognition_description: "Synthetic packaging",
        preparation: { state: "other", description: "oven baked" },
        provenance: { source: "estimate" },
        basis_amount: 100,
        basis_unit: "g",
        nutrients: { energy_kcal: 100 },
      },
    );
    expect(saved.status).toBe(201);
    ids.push(saved.body.product.id);
  }
  const legacy = await legacyProduct(t, s.profileA, "Echo");
  const recipe = await diary<{ recipe: { id: string } }>(t, s.token, "POST", `${root()}/recipes`, {
    name: "Foxtrot",
    servings: 2,
    recognition_description: "Green soup",
    nutrients: { energy_kcal: 200 },
    ingredients: [estimate("Alpha", 200, { product_id: ids[0] })],
  });
  for (const sort of ["name", "recent"]) {
    let cursor: string | null = null;
    const seen: Food[] = [];
    do {
      const page: { body: Page } = await diary<Page>(
        t,
        s.token,
        "GET",
        `${root()}/foods?limit=2&sort=${sort}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      seen.push(...page.body.items);
      cursor = page.body.next_cursor;
    } while (cursor);
    expect(new Set(seen.map((f) => f.id)).size).toBe(6);
    if (sort === "name")
      expect(seen.map((f) => f.name)).toEqual([
        "Alpha",
        "Bravo",
        "Charlie",
        "Delta",
        "Echo",
        "Foxtrot",
      ]);
    expect(seen.find((f) => f.id === legacy)?.food_kind).toBeNull();
    expect(seen[0]).not.toHaveProperty("nutrients");
  }
  for (const [q, expected] of [
    ["vanilla", ["Bravo"]],
    ["oven baked", ["Alpha", "Bravo", "Charlie", "Delta"]],
    ["Green soup", ["Foxtrot"]],
  ] as const) {
    const found = await diary<Page>(
      t,
      s.token,
      "GET",
      `${root()}/foods?q=${encodeURIComponent(q)}&sort=name`,
    );
    expect(found.body.items.map((f) => f.name)).toEqual(expected);
  }
  const basics = await diary<Page>(
    t,
    s.token,
    "GET",
    `${root()}/foods?food_kind=basic&sort=name&limit=1`,
  );
  expect(basics.body.items.map((f) => f.name)).toEqual(["Alpha"]);
  const next = await diary<Page>(
    t,
    s.token,
    "GET",
    `${root()}/foods?food_kind=basic&sort=name&limit=1&cursor=${basics.body.next_cursor}`,
  );
  expect(next.body.items.map((f) => f.name)).toEqual(["Charlie"]);
  for (const query of [
    "food_kind=product&sort=name",
    "food_kind=basic&sort=recent",
    "food_kind=basic&sort=name&q=Alpha",
  ])
    expect(
      (await diary(t, s.token, "GET", `${root()}/foods?${query}&cursor=${basics.body.next_cursor}`))
        .status,
    ).toBe(400);
  expect(
    (await diary<Page>(t, s.token, "GET", `/profiles/${s.profileB}/foods`)).body.items,
  ).toEqual([]);
  const logged = await diary<{ meal: { entries: { id: string }[] } }>(
    t,
    s.token,
    "POST",
    `${root()}/meals`,
    {
      diary_date: "2020-01-01",
      entries: [
        estimate("Alpha", 50, { product_id: ids[0] }),
        estimate("Soup", 50, { recipe_id: recipe.body.recipe.id }),
      ],
    },
  );
  const recent = await diary<Page>(t, s.token, "GET", `${root()}/foods?sort=recent&limit=2`);
  expect(new Set(recent.body.items.map((f) => f.id))).toEqual(
    new Set([ids[0], recipe.body.recipe.id]),
  );
  expect(recent.body.items.every((f) => f.last_used_at !== null)).toBe(true);
  const entry = logged.body.meal.entries[0];
  await diary(t, s.token, "PATCH", `${root()}/entries/${entry?.id}?version=1`, {
    product_id: ids[1],
  });
  const changed = await diary<Page>(t, s.token, "GET", `${root()}/foods?sort=name`);
  expect(changed.body.items.find((f) => f.id === ids[0])?.last_used_at).toBeNull();
  expect(changed.body.items.find((f) => f.id === ids[1])?.last_used_at).not.toBeNull();
  expect((await diary(t, s.carolToken, "GET", `${root()}/products/${ids[0]}`)).status).toBe(403);
});
