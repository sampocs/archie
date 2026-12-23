// The Keychain item may be missing or half-written; anything unreadable is "nothing waiting".
export function parseSharedWaitingCards(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}
