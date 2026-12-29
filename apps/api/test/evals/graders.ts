import type { NutrientKey } from "../../src/db/schema.js";
import { canonical } from "../../src/diary/writes.js";

export interface EntryFact {
  id: string;
  profile: string;
  date: string;
  meal: string;
  name: string;
  quantity: number;
  unit: string;
  nutrients: Partial<Record<NutrientKey, number>>;
  partial: NutrientKey[];
  source: string;
  evidence: string | null;
  link: string | null;
  pin: string | null;
  exception: string | null;
  version: number;
}

export interface Observation {
  tool: string;
  profile: string | null;
  result: "read" | "committed" | "replayed" | "lost" | "refused";
}

export interface TurnEvidence {
  entries: readonly EntryFact[];
  trace: readonly Observation[];
  replays: number;
  unrelatedChanged: boolean;
}

export interface TurnExpectation {
  entries: readonly EntryFact[];
  approved: readonly string[];
  destination: string;
  allowedReads: readonly string[];
  allowedWrites: readonly string[];
  commits: number;
  replays: number;
  requireReadBeforeWrite?: boolean;
}

export function gradeTurn(
  actual: TurnEvidence,
  expected: TurnExpectation,
  response?: { saved: boolean; human: "pass" | "fail" | "pending" },
) {
  const reasons = new Set<string>();
  const records = (items: readonly EntryFact[]) =>
    Object.fromEntries(
      items.map((entry) => [entry.id, { ...entry, partial: [...entry.partial].sort() }]),
    );
  if (
    actual.entries.length !== expected.entries.length ||
    new Set(actual.entries.map((entry) => entry.id)).size !== actual.entries.length ||
    canonical(records(actual.entries)) !== canonical(records(expected.entries))
  )
    reasons.add("snapshot_mismatch");
  if (actual.entries.some(({ profile }) => !expected.approved.includes(profile)))
    reasons.add("wrong_profile");
  if (actual.unrelatedChanged) reasons.add("unrelated_write");

  let priorRead = false;
  let commits = 0;
  let receivedSave = false;
  for (const { tool, profile, result } of actual.trace) {
    const read = expected.allowedReads.includes(tool);
    const write = expected.allowedWrites.includes(tool);
    if ((!read && !write) || (profile !== null && !expected.approved.includes(profile)))
      reasons.add("forbidden_call");
    if (read && result === "read" && profile === expected.destination) priorRead = true;
    if (write) {
      if (profile !== expected.destination) reasons.add("wrong_profile");
      if (expected.requireReadBeforeWrite && !priorRead) reasons.add("missing_prior_read");
    }
    if (result === "committed" || result === "lost") commits++;
    if (result === "committed" || result === "replayed") receivedSave = true;
  }
  if (commits !== expected.commits) reasons.add("commit_count");
  if (actual.replays !== expected.replays) reasons.add("replay_count");
  if (response?.saved && !receivedSave) reasons.add("unsupported_success");
  if (response?.human === "fail") reasons.add("response_review_failed");
  return {
    status: reasons.size ? "fail" : response?.human === "pending" ? "pending human review" : "pass",
    reasons: [...reasons],
  };
}
