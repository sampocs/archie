import { keyboardOverlap } from "./useKeyboardInset";

const WINDOW_HEIGHT = 874;

test("a docked keyboard covers the page from its top edge down", () => {
  expect(keyboardOverlap({ screenX: 0, screenY: 538, width: 402, height: 336 }, WINDOW_HEIGHT)).toBe(336);
});

test("a keyboard below the page covers none of it", () => {
  expect(keyboardOverlap({ screenX: 0, screenY: WINDOW_HEIGHT, width: 402, height: 336 }, WINDOW_HEIGHT)).toBe(0);
});

test("the zero frame iOS reports under Prefer Cross-Fade Transitions pads nothing, not the whole page", () => {
  expect(keyboardOverlap({ screenX: 0, screenY: 0, width: 0, height: 0 }, WINDOW_HEIGHT)).toBe(0);
});
