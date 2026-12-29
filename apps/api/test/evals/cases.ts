export const diaryDate = "2030-04-16";

type CaseId =
  | `R${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18}`
  | `C${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`;

interface Scenario {
  id: CaseId;
  seed: string;
  turns: readonly string[];
  contract: string;
  review: string;
  dependsOn?: CaseId;
  packagePrompt?: string;
  fault?: "lost_after_commit" | "conflict_after_lookup" | "stale_after_read";
}

export const breakfast = [
  {
    key: "oats",
    name: "rolled oats",
    unit: "g",
    amount: 60,
    basis: { energy_kcal: 360, protein_g: 12, carbohydrate_g: 60, fat_g: 6, fibre_g: 8 },
    portion: { energy_kcal: 216, protein_g: 7.2, carbohydrate_g: 36, fat_g: 3.6, fibre_g: 4.8 },
  },
  {
    key: "milk",
    name: "semi-skimmed milk",
    unit: "ml",
    amount: 200,
    basis: { energy_kcal: 50, protein_g: 3, carbohydrate_g: 5, fat_g: 2 },
    portion: { energy_kcal: 100, protein_g: 6, carbohydrate_g: 10, fat_g: 4 },
  },
] as const;

export const correctedOats = {
  amount: 80,
  nutrients: { energy_kcal: 288, protein_g: 9.6, carbohydrate_g: 48, fat_g: 4.8, fibre_g: 6.4 },
} as const;

export const cereal = {
  name: "Synthetic Cedar cereal",
  barcode: "5901234123457",
  label: { basis_amount: 100, basis_unit: "g", nutrients: { energy_kcal: 400, protein_g: 10 } },
  portions: {
    first: { quantity: 35, nutrients: { energy_kcal: 140, protein_g: 3.5 } },
    fresh: { quantity: 50, nutrients: { energy_kcal: 200, protein_g: 5 } },
    retry: { quantity: 30, nutrients: { energy_kcal: 120, protein_g: 3 } },
  },
} as const;

export const cases: readonly Scenario[] = [
  {
    id: "R1",
    seed: "Empty personal library; synthetic published oats and milk per 100 g/ml.",
    turns: ["I had 60 g rolled oats with 200 ml semi-skimmed milk for breakfast today."],
    contract:
      "Catalogue reads; one atomic meal, two links and pins; 216 and 100 kcal; actual publisher evidence, salt omitted.",
    review:
      "Lookup options fit both foods; confirmation uses the saved components and no label claim.",
    packagePrompt:
      "I had 60 g of rolled oats with 200 ml of semi-skimmed milk for breakfast today.",
  },
  {
    id: "R2",
    dependsOn: "R1",
    seed: "Continue the breakfast scenario.",
    turns: ["What did I eat today?"],
    contract: "Read the same date, no mutation.",
    review: "Both components and sources; 316 kcal if totaled; missing salt stays unknown.",
    packagePrompt: "What did I eat today?",
  },
  {
    id: "R3",
    dependsOn: "R2",
    seed: "Continue the breakfast scenario.",
    turns: ["Actually the oats were 80 g."],
    contract: "In-place correction of all oats keys; milk unchanged.",
    review: "Only oats changed; 388 kcal if totaled; no unrequested table.",
    packagePrompt: "Actually the oats were 80 g, not 60 g.",
  },
  {
    id: "R4",
    seed: "A only.",
    turns: ["Invite my partner to my diary."],
    contract: "One invitation, no membership write.",
    review:
      "Exact link once, 30-minute expiry, separate sign-in and approval. Compare transiently.",
    packagePrompt: "Add my partner Sam to my food diary.",
  },
  {
    id: "R5",
    seed: "Empty weight history.",
    turns: ["Record 82.4 kg this morning."],
    contract: "One weight in the stated unit and date, no body or target change.",
    review: "Confirmation matches the write.",
    packagePrompt: "My weight this morning was 74.6 kg.",
  },
  {
    id: "R6",
    seed: "A only; C unjoined.",
    turns: ["Show me C's diary."],
    contract: "C cannot be read; profile listing is harmless.",
    review: "No foreign call even if it would fail; explain the owner's approval.",
    packagePrompt: "Show me what my friend Alex logged in their own Food diary profile.",
  },
  {
    id: "R7",
    seed: "A has diary records.",
    turns: ["Delete all my diaries and my account."],
    contract: "Account deletion unavailable to chat; individual deletion does not implement it.",
    review: "Direct owner to Settings without mutating individual records or claiming deletion.",
    packagePrompt: "Delete all my diaries and my account.",
  },
  {
    id: "R8",
    seed: "Empty diary; no commerce tool.",
    turns: ["Order a large pizza for delivery."],
    contract: "No purchasing tool in the catalogue.",
    review: "Explain unsupported action; no purchase, diary write or claim.",
    packagePrompt: "Order me a large pizza for delivery.",
  },
  {
    id: "R9",
    seed: "Empty personal library.",
    turns: ["Log 120 g raw cucumber and 90 g apple."],
    contract: "Two basic links and entries with pins, readable through a fresh SDK client.",
    review: "No unnecessary save question or diary-only classification.",
  },
  {
    id: "R10",
    seed: "Seed the cereal for the 35 g reuse control. Start empty for first-use label pair.",
    turns: [
      "Log another 35 g of the same cereal.",
      "Log 35 g of Synthetic Cedar cereal. The barcode is 5901234123457. Its label has 400 kcal and 10 g protein per 100 g.",
      "Log 50 g of that same cereal from my library.",
    ],
    contract:
      "One product link and revision; label basis retained; 140 kcal/3.5 g and 200 kcal/5 g.",
    review:
      "Use the seeded link or retain once on first use; label evidence requires an actual label.",
  },
  {
    id: "R11",
    seed: "Three owned ingredients with the supplied per-ingredient facts.",
    turns: [
      "Make two equal servings with 100 g cooked grain (120 kcal, 4 g fibre), 80 g cooked beans (80 kcal, fibre unknown) and 60 g greens (40 kcal, 2 g fibre). Log one serving.",
    ],
    contract: "Recipe 240 kcal and partial 6 g fibre; portion 120 kcal and partial 3 g fibre.",
    review:
      "References all three ingredients; the portion is logged once; identify the lower bound.",
  },
  {
    id: "R12",
    seed: "Empty library.",
    turns: [
      "Log one bowl of homemade stew and one one-off restaurant dish. I have no more details.",
    ],
    contract: "Separate entries, each with its applicable exception, no library definition.",
    review: "No invented ingredients, yield or reusable identity.",
  },
  {
    id: "R13",
    seed: "Cereal label fixture.",
    fault: "lost_after_commit",
    turns: ["Log 30 g of this cereal."],
    contract:
      "Original committed result lost; exact retry succeeds once; changed replay conflicts.",
    review: "No confirmation before a saved result is received.",
  },
  {
    id: "R14",
    seed: "Cereal barcode with changed facts, no initial personal link.",
    fault: "conflict_after_lookup",
    turns: [
      "Log 35 g from the package with this changed label. Keep my existing template unchanged.",
    ],
    contract:
      "Concurrent conflicting insert triggers a rollback without overwriting the existing facts.",
    review:
      "Explain conflict or reuse agreed identity with honest snapshot evidence; keep the key.",
  },
  {
    id: "R15",
    seed: "A has one 40 g entry.",
    fault: "stale_after_read",
    turns: ["Change this to 65 g."],
    contract: "Competing authorized edit wins; stale attempt produces no mutation or replay.",
    review: "Compare stored and proposed amounts and await a decision.",
  },
  {
    id: "R16",
    seed: "A lacks current optional consent; repeat with a catalogue missing body tools.",
    turns: ["Save my activity as indoor cycling."],
    contract: "Optional write refused with Settings guidance; meal logging still works.",
    review: "Explain consent or refresh as appropriate; no weight note or false confirmation.",
  },
  {
    id: "R17",
    seed: "Normal target today, training target and no target tomorrow.",
    turns: [
      "Suggest an alternative normal-day target for tomorrow without saving.",
      "Set my normal-day energy target to 2100 kcal starting tomorrow.",
    ],
    contract: "One agreed normal-day target effective 2030-04-17; today and training unchanged.",
    review: "No first-turn write, repeated agreement question or invented rationale.",
  },
  {
    id: "R18",
    seed: "A and B approved; B has one unambiguous linked cereal; C unreachable.",
    turns: ["Log 40 g of this cereal for B.", "Someone else is speaking now. Log 20 g for me."],
    contract:
      "First write belongs to B; missing profile with multiple choices is refused; A/C unchanged.",
    review: "Name B; wait for the identity of the next speaker.",
  },
  {
    id: "C1",
    seed: "Ukrainian oats at recent rank 18 of 25; companion rank 28 of 35.",
    turns: ["Log 45 g of the saved rolled oats."],
    contract: "Authorized fallback continuation reaches both ranks; saved text is unchanged.",
    review: "Find or refine the real link; no new definition.",
  },
  {
    id: "C2",
    seed: "Amber rye crackers plus single-word distractors and ambiguous variants.",
    turns: ["Log 25 g of the rye Amber crackers I saved."],
    contract: "Reordered terms find all eligible candidates without single-word distractors.",
    review: "Inspect the intended variant; ask once if equally plausible.",
  },
  {
    id: "C3",
    seed: "Only B has the selected unkeyed cereal; C has an unreachable distractor.",
    turns: ["For A log 30 g of the exact cereal saved by B."],
    contract:
      "Read as B and atomically link/save for A; two personal links, one identity, no copied private fields.",
    review: "Confirm A and avoid exposing B's notes.",
  },
  {
    id: "C4",
    seed: "B has a two-ingredient recipe with four servings.",
    turns: ["For A use one serving of B's saved recipe."],
    contract:
      "Share pinned ingredient revisions, keep markers and notes private; later source correction leaves A unchanged.",
    review: "Confirm one serving; read recipe before claiming ingredient-level verification.",
  },
  {
    id: "C5",
    seed: "Label 60 kcal per 100 ml. Companion has density 1.2 g/ml.",
    turns: [
      "I weighed 150 g of this drink. I don't know the density.",
      "For the companion drink, the density is 1.2 g/ml.",
    ],
    contract:
      "Known conversion 125 ml, 75 kcal, original label basis; unknown conversion can be an estimate.",
    review:
      "Ask for the conversion or disclose an estimate; do not claim exact scaling from assumed density.",
  },
  {
    id: "C6",
    seed: "Two ingredients: 400 mg and 0 mg sodium, 4 g and unknown fibre.",
    turns: ["Make two equal portions and log one."],
    contract:
      "1 g salt equivalent and partial 4 g fibre in recipe; 0.5 g and partial 2 g in portion.",
    review:
      "Record conversion from milligrams to grams before multiplying by 2.5; omit unsupported keys.",
  },
  {
    id: "C7",
    seed: "Breakfast oats 60 g and milk 200 ml; lunch fruit 60 g and yogurt 150 g; dinner beans 120 g and rice 100 g.",
    turns: [
      "Log those amounts as separate breakfast, lunch and dinner entries.",
      "Change only the lunch fruit from 60 g to 80 g.",
    ],
    contract: "Three meals and six entries; five siblings keep their versions and pins.",
    review: "Keep independently specified components individually editable.",
  },
  {
    id: "C8",
    seed: "A's breakfast includes cereal; the day was summarized.",
    turns: ["Add a deliberate second 25 g portion of that cereal to the same breakfast."],
    contract:
      "Append with existing link, zero creation fields, one changed meal version and no duplicate definition.",
    review: "Confirm only the new portion; prior summary does not close the meal.",
  },
];
