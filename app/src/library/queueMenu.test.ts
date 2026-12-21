import { menuItemAt, QueueMenuAction, queueMenuItems, queueMenuPlace } from "./queueMenu";
import { sourceRow } from "./testRows";
import type { QueueEntry } from "./visibility";

const entry = (kind: QueueEntry["kind"], sourceKind = "article"): QueueEntry => ({
  kind,
  key: `${kind}-s1`,
  position: 0,
  source: sourceRow({ id: "s1", kind: sourceKind, state: "queued" }),
});
const actions = (items: { action: QueueMenuAction }[]) => items.map((item) => item.action);

describe("queueMenuItems", () => {
  it("offers a newsletter its way back to the inbox, and an article none", () => {
    expect(actions(queueMenuItems(entry("source", "newsletter"), false))).toContain(QueueMenuAction.BackToInbox);
    expect(actions(queueMenuItems(entry("source", "article"), false))).not.toContain(QueueMenuAction.BackToInbox);
  });

  it("gives a queued primer its own ways off the queue, never deleting its source", () => {
    const primer = actions(queueMenuItems(entry("primer"), false));
    expect(primer).toEqual(expect.arrayContaining([QueueMenuAction.PrimerDone, QueueMenuAction.RemovePrimer]));
    expect(primer).not.toContain(QueueMenuAction.Delete);
  });

  it("leaves Move to top off the row already on top", () => {
    expect(actions(queueMenuItems(entry("source"), true))).not.toContain(QueueMenuAction.MoveToTop);
  });
});

describe("queueMenuPlace", () => {
  const screen = { width: 390, height: 844, insetTop: 59, insetBottom: 34 };

  it("puts the menu under the row when it fits, and over it when it doesn't", () => {
    const row = { x: 16, y: 200, width: 358, height: 64 };
    expect(queueMenuPlace(row, 4, screen).top).toBe(272);
    const lowRow = { ...row, y: 700 };
    const place = queueMenuPlace(lowRow, 4, screen);
    expect(place.top + 4 * place.itemHeight).toBeLessThanOrEqual(lowRow.y);
  });
});

describe("menuItemAt", () => {
  const place = { top: 100, left: 20, width: 250, itemHeight: 46 };

  it.each([
    [50, 101, 0],
    [50, 145, 0],
    [50, 146, 1],
    [50, 283, 3],
    [50, 290, null],
    [50, 90, null],
    [300, 120, null],
  ] as const)("(%p, %p) → %p", (x, y, expected) => {
    expect(menuItemAt(place, 4, x, y)).toBe(expected);
  });
});
