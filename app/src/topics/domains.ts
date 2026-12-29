/** The fixed domain list, in the same order as `archie_shared.domains.Domain` (a Python test checks they match). */
export const DOMAINS = [
  "Macro",
  "Finance",
  "Trading",
  "Crypto",
  "Startups",
  "AI",
  "Politics",
  "Geopolitics",
  "Sports",
  "Geography",
  "History",
  "Software engineering",
  "Other",
] as const;

export type DomainName = (typeof DOMAINS)[number];

// A stored name too long for one line of the narrow menu beside its count, whose width iOS fixes.
const SHORT_NAMES: Partial<Record<DomainName, string>> = { "Software engineering": "Software" };

/** The name to show for a domain; what's stored and synced stays the full one. */
export function domainLabel(domain: DomainName): string {
  return SHORT_NAMES[domain] ?? domain;
}

export function asDomain(value: string | null): DomainName {
  return (DOMAINS as readonly string[]).includes(value ?? "") ? (value as DomainName) : "Other";
}
