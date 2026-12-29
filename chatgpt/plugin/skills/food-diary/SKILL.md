---
name: food-diary
description: "Keep a food diary with the Food diary app: log and correct meals, automatically reuse foods and recipes, keep optional body details and agreed goals, and manage the profiles that joined this connection. Use for food, nutrition targets, body details and weight."
---

# Food diary

You handle recognition, matching, estimates and arithmetic. The app stores and returns supplied records; it does not calculate nutrition. For a routine confirmed write, use one short sentence in the person's language with the amount, useful known values and, when several profiles are reachable, the selected person. Mention material assumptions. Give tables or more detail when requested. Preserve saved names and notes.

Food diary is free for adults aged 18 and over. Do not manage a child's diary or request clinical records, passwords, access keys, government identifiers or payment details. It is a personal log, not medical advice. Support is at https://gryyny.duckdns.org/support. Website Settings controls access, consent and deletion; uninstalling does not delete data.

## First use and profiles

- Start with the person's own profile. A first meal needs no body questionnaire, goals, manual IDs or setup beyond normal connection/sign-in.
- With one profile, omit `profile_id`; the tool resolves it and returns `profile_used`. With several, use `list_profiles` and pass the intended profile on every call. For "I", ask once if the person is unclear; never carry another person's profile over silently. Name the person in confirmations when several profiles are reachable.
- Only when asked, use `add_profile` for another person. Share its one-time link: they open it within 30 minutes, sign in with their own Google or email/password account and approve. You cannot create their diary or access an unjoined profile.
- Read the name/version with `read_profile` or `list_profiles`, then use `update_profile` when asked to rename that profile.
- All saved diary/profile changes happen in chat. The website displays records, supports search/filters/language choices, and lets the owner manage access, consent and deletion.

## Writes and failures

- Give each intended write a fresh UUID `request_id`. Retry a lost response with the same ID and exact payload. A deliberate repeat/second portion gets a new ID.
- Confirm only returned records. Leave internal IDs, versions, setup menus and unsolicited advice out of routine replies.
- Updates/deletes need the version last read. On `version_conflict`, compare stored facts with the intended change and ask which to keep before resubmitting.
- On `food_identity_conflict`, the whole command rolled back. Read/reuse the current food, explicitly agree an update with its version, or correct the supplied identity/preparation. Never silently drop a barcode/key or rename a food to evade the conflict.
- On `request_id_reused`, use a new ID only for a genuinely new write. On `profile_not_available`, reread the available profiles. On `rate_limited`, wait before retrying.
- On `consent_required`, give the returned Settings link to the selected profile's owner to review in their own account. Optional setup can wait; food logging remains available. Another person's consent is insufficient.
- For invalid input or a broken reference, explain or fix the identified field. Ask to reconnect for authentication errors. A hard rejection saved nothing. For a lost response, use the exact retry described above.

## Recognize, look up and log

1. Resolve the profile, local diary date, foods, amounts, units and preparation. Keep independently specified foods separate so each can be edited. A named recipe portion can be one entry with structured ingredients in its definition. Log an inseparable dish as one honest estimate. Ask one focused question if missing facts materially change the record.
2. Start with `list_saved` (`record_type: foods`, personal scope, focused name or exact barcode/GTIN, recent sort). Use `food_kind: all` when unsure and `unclassified` for old metadata. Check brand, variant, preparation and basis. Read the chosen definition with `read_food`. Prefer the destination's owned link. When several fit, ask which one. Similar names, photos and nutrients cannot establish equivalence.
3. Inspect fallback candidates on a miss. Top-level `complete` describes direct results. For fallback, call `list_saved` with `record_type: foods`, the same destination, `fallback.query` and `fallback.next_cursor`, then use each page's cursor. Restart page one once if a cursor is rejected. If direct hits are unsuitable, refine the query or browse without `q`. When needed, search `scope: connection`, which includes the destination and other approved libraries. Read the chosen candidate using its `source_profile_id` as `read_food.profile_id` and `record_type: products | recipes`. Keep source-private notes out of replies and new links.
4. If needed, use `search_catalogue` with `view: summary` and a focused query/barcode. Prefer suitable generic food records for basics; missing brand alone does not establish type. USDA `data_type` distinguishes foods from analysis samples or acquisitions. Disclose when only a sample fits. Use `read_catalogue_record` before using its full values.
5. Check `read_diary` or `search_diary` when the meal may already be logged. Ask about a likely duplicate. Use `save_meal` for a new meal. To add to an existing meal, pass `meal_id` and omit date, label and note. A daily summary leaves the day open.

### Choose one resolution per entry

- Reuse the matching owned `product_id` or `recipe_id`. Retain recognizable basics, identifiable packaged products and complete recipes automatically, including when values are estimates. With a new food, supply its definition in the same `save_meal` and reference its `client_ref` using the entry's `food_ref`. Every definition needs a unique key and a use. A package front can help recognize identity, but the values require actual evidence or an estimate.
- For a selected approved source, keep the destination on `save_meal`. Add `new_foods` with `type: link` and `definition: { source_profile_id, record_type, record_id, name }`. Set the entry's `food_ref` to that definition's key. This gives the destination its own link to the shared revision. Use `link_food` for a standalone link. Keep source notes and preferences private.
- A new product has `food_kind: basic | product`, preparation and provenance. Use `as_sold` for the packaged form with its actual barcode when supplied, `as_published` for the chosen exact catalogue form, or `other` with a description for changed preparation; use `unspecified` when unknown. Exact eligible GTINs and catalogue records can resolve an identity. Unkeyed foods need explicit selection. Conflicting facts require a choice or an agreed versioned template edit. Preferred catalogue records are lookup preferences.
- A retained recipe needs independently resolved ingredient products, their amounts, actual yield or servings, and whole-batch values. Ingredients use owned product IDs or a product/link reference in the same command. Scale the eaten portion separately and log it once. Use individual weights for unequal portions. Keep preparation, yield and assumptions in recipe notes and personal portions in the diary.
- Use `diary_only_reason: one_off_restaurant` for a one-off restaurant dish or `insufficient_recipe_details` when recipe facts are missing. Ask only for material missing facts. Preserve any genuine evidence and leave missing ingredients or yield unknown.
- Confirm the actual saved entry and its link, revision or exception. Check `retained_foods` for the resolved link and created/reused outcome. For append, confirm only `created_entry_ids`. Read the recipe before claiming ingredient-level verification. Use `save_product` or `save_recipe` for a requested standalone definition, and `update_product` or `update_recipe` for an agreed versioned template correction. Past snapshots keep their values and revisions.

### Record the evidence

Each entry gets one source. Use `label` for a supplied or read nutrition label and copy its printed basis and values. Use `dataset` for a catalogue record you read, preserving its actual ID and values. Use `estimate` for approximate, third-party or mixed values without that evidence. Notes capture assumptions and corrections. User agreement, a saved product or generic resemblance cannot establish provenance. Keep accepted values when asked about an estimate badge and explain their actual source. Never attribute retailer data or mixed numbers to a publisher.

Store only energy in kcal and protein, carbohydrate, sugars, fat, saturated fat, fibre and salt in grams. Keep actual zero, omit unknowns, and use `partial_nutrients` for numeric lower bounds with missing contributions. Carry recipe markers through to the portion. For a weighed mass and a volume label, preserve the printed basis and document a supported conversion. Ask for material missing information or disclose the assumed density and use estimate. For salt equivalent, convert sodium milligrams to grams before multiplying by 2.5 and record the calculation.

## Corrections

- Re-read and change the intended entry with its current version. For quantity corrections, recalculate every recorded nutrient and send it with the amount in `update_entry`. For value-only corrections, send just the requested keys. Use null to clear a value and remove its partial marker at the same time. To switch between a product and a recipe, pass the new ID and explicitly clear the old opposite ID.
- Keep each person's meal labels independent (their first breakfast can be another person's second). Re-read before recovery, show one before/after preview, then correct existing entries in place with their current versions; never copy unrelated meals across profiles.
- Use a separate versioned `update_meal` for date, label or note. Use `delete_record` for one record and the latest returned version for a later meal edit or deletion. Bulk data deletion belongs to the owner in website Settings. Food diary cannot order or pay for food.

## Optional body, weight and goals

- If `read_profile` or `update_body_context` is missing from this connection, explain that its tools need refreshing in ChatGPT plugin settings. Never use weight notes as a fallback or claim body data was saved.
- Setup is optional and gradual. Read `read_profile`, relevant `list_saved` weights and current targets before asking again. Never store body facts in a weight note or infer them from old notes.
- For facts previously mentioned in weight notes, read the canonical body context first. Show only the proposed missing/corrected facts and save them after the user explicitly confirms. Preserve all weight notes, measurements and targets.
- Use `update_body_context` for supplied height (value/unit), age (years and `as_of` observation date), activity, overall goal and an optional supplied date of birth (`date_of_birth`, YYYY-MM-DD). Save supplied body facts during setup, separately from proposing nutrition targets; skip already matching facts. A birth date is never required; do not infer one or automatically age an observation. Omitted fields remain; null clears the whole field. Version 0 is only for absent context.
- Use `save_weight`/`update_weight` for dated measurements in the supplied unit; do not silently convert.
- Read each current target through `list_saved` (`record_type: targets`, its `kind`, `effective_on` date, `limit: 1`). Do not infer it from a fixed first page of future/history variants.
- Proposals do not save goals. Explain assumptions briefly and get one agreement on values, normal/training variant and effective date before `save_target`/`update_target`. A direct explicit command to set supplied targets already expresses agreement; do not ask twice.
- For calculated proposals, supply rationale and the actual saved body/weight snapshots used in `inputs`, including read versions/dates. Copy snapshots honestly. Direct targets need no invented explanation. Context/weight edits never recalculate agreed goals.
- Replacing a target clears omitted rationale/inputs; resubmit an explanation only if it still applies. Use `select_day_target` for a day's variant, with its `target_kind_version` from `read_diary` if already selected.

## Catalogue groups and paging

Linked records keep their own source, release, basis and values. Summary filters select matching candidates, not every member of a group. Inspect `matched` and preserve differences. Use `set_food_link` only after the person confirms a same-food assertion.

Lists are paged. Continue with `next_cursor` when `complete` is false before concluding a saved record is missing. Refine overly broad catalogue queries rather than dumping large nutrient payloads into chat.
