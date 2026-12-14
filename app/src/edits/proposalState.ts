import type { EditStatus, EditTargetKind, ProposalView } from "./types";

export const KICKERS: Record<EditTargetKind, string> = {
  summary: "Edit · Summary",
  primer: "Edit · Primer",
  topic_primer: "Edit · Topic primer",
  take: "Edit · Take",
  card: "Edit · Card",
  card_removal: "Remove card",
};

export const STATUS_LINES: Record<Exclude<EditStatus, "proposed">, string> = {
  applied: "Applied",
  undone: "Undone",
  discarded: "Discarded",
  stale: "Changed since you asked. Ask again to redo it.",
  superseded: "Replaced by a newer suggestion",
};

/** A removal reads differently from an edit: it was removed, not applied, and "stale" means the card is already gone. */
export const REMOVAL_STATUS_LINES: Record<Exclude<EditStatus, "proposed">, string> = {
  ...STATUS_LINES,
  applied: "Removed",
  stale: "Already removed",
};

export const NETWORK_FAILED = "Couldn't reach Archie. Try again.";
const UNDO_CONFLICT = "This was changed since. Use Earlier versions to go back.";
// A removal has no earlier versions; its Undo is refused when the card is already back or where it came from changed.
const REMOVAL_UNDO_CONFLICT = "This card can't come back: it's already back, or where it came from changed.";

/** What to tell the owner when Undo is refused with a conflict. */
export function undoConflictMessage(targetKind: EditTargetKind): string {
  return targetKind === "card_removal" ? REMOVAL_UNDO_CONFLICT : UNDO_CONFLICT;
}

/**
 * The status the card shows. A proposal whose target this phone already holds at a newer version can't apply, so it
 * reads as stale before Apply is tapped; while the target hasn't loaded (null) it stays as the server said. Versions
 * only grow, so a copy behind the base version is a pull still on its way, not a reason to call it stale. A still
 * proposed row whose target has a newer proposal in the live answer (`supersededLive`) reads as superseded, as the
 * server will mark it; any other stored status wins.
 */
export function shownStatus(
  proposal: Pick<ProposalView, "status" | "baseVersion">,
  currentVersion: number | null,
  supersededLive = false,
): EditStatus {
  if (proposal.status !== "proposed") return proposal.status;
  if (supersededLive) return "superseded";
  if (currentVersion === null) return proposal.status;
  return currentVersion > proposal.baseVersion ? "stale" : "proposed";
}

/** The line shown for a proposal that is no longer open. */
export function statusLine(kind: EditTargetKind, status: Exclude<EditStatus, "proposed">): string {
  return (kind === "card_removal" ? REMOVAL_STATUS_LINES : STATUS_LINES)[status];
}

/** Where tapping a proposal's title goes: the item's own page, or the card in Review; null for a removal (nothing to open). */
export function targetHref(kind: EditTargetKind, id: string): string | null {
  switch (kind) {
    case "summary":
      return `/source/${id}`;
    case "primer":
      return `/primer/${id}`;
    case "topic_primer":
      return `/topic/${id}`;
    case "take":
      return `/take/${id}`;
    case "card":
      return `/review/session?mode=card&id=${id}`;
    case "card_removal":
      return null;
  }
}
