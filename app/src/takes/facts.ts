import type { TakeRow } from "./takes";

/** One thing the server found that bears on a take: what it is, who says so, and the page it is on. */
export type TakeFact = { side: "for" | "against"; fact: string; source: string; url: string };

/** What the facts section shows: the facts, a look-up under way or given up on, or that nothing was found. */
export type FactsView = { facts: TakeFact[]; note: "checking" | "failed" | "none" | null };

/**
 * A take's facts, supporting ones first. Facts from an earlier look-up stay up while a new one runs. Null for a take
 * whose facts were never looked up (one saved before takes had them): the page leaves the section out.
 */
export function factsView(take: Pick<TakeRow, "facts" | "factsStatus">): FactsView | null {
  if (take.factsStatus === null) return null;
  const all = parseFacts(take.facts);
  const facts = [...all.filter((fact) => fact.side === "for"), ...all.filter((fact) => fact.side === "against")];
  if (take.factsStatus === "checking" || take.factsStatus === "failed") return { facts, note: take.factsStatus };
  return { facts, note: facts.length === 0 ? "none" : null };
}

/** The ids of the items a take came from. */
export function takeSourceIds(take: Pick<TakeRow, "sourceIds">): string[] {
  const parsed = parseList(take.sourceIds);
  return parsed.filter((id): id is string => typeof id === "string");
}

function parseFacts(json: string): TakeFact[] {
  return parseList(json).filter((value): value is TakeFact => {
    if (typeof value !== "object" || value === null) return false;
    const { side, fact, source, url } = value as Record<string, unknown>;
    // The page opens the link, so only a web address counts as one.
    const linked = typeof url === "string" && /^https?:\/\//i.test(url);
    return (side === "for" || side === "against") && typeof fact === "string" && typeof source === "string" && linked;
  });
}

function parseList(json: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
