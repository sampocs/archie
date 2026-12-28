/** How long an item's original and its summary take, for the line under the item page's title. */

import { readingMinutes, wordCount } from "@/library/primer";
import type { SummaryContent } from "@/ui/summaryContent";

type SourceLength = { kind: string; wordCount: number | null; durationSeconds: number | null };

/** "Article 17 min · Summary 2 min"; whichever isn't known yet is left out, and null when neither is. */
export function lengthLine(source: SourceLength, summary: SummaryContent | null): string | null {
  const original = originalMinutes(source);
  const parts = [
    original === null ? null : `${originalNoun(source.kind)} ${minutesLabel(original)}`,
    summary === null ? null : `Summary ${minutesLabel(readingMinutes(summaryWords(summary)))}`,
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** An episode or video takes as long as it runs (never its transcript's reading time); anything else, a read. */
function originalMinutes(source: SourceLength): number | null {
  if (source.durationSeconds !== null) return Math.max(1, Math.ceil(source.durationSeconds / 60));
  if (source.kind === "podcast" || source.kind === "youtube") return null;
  return source.wordCount ? readingMinutes(source.wordCount) : null;
}

function originalNoun(kind: string): string {
  if (kind === "article") return "Article";
  if (kind === "podcast") return "Episode";
  if (kind === "youtube") return "Video";
  if (kind === "x") return "Post";
  if (kind === "newsletter") return "Email";
  return "Original";
}

/** The words the page shows: the gist, the key ideas and the rough numbers. */
function summaryWords(summary: SummaryContent): number {
  const shown = [summary.gist, ...summary.key_ideas.map((item) => item.idea), ...summary.numbers.map((item) => item.fact)];
  return wordCount(shown.join(" "));
}

/** "17 min", "1 hr", "2 hr 50 min". */
function minutesLabel(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`;
}
