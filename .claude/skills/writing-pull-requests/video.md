# The review video

A video replaces reading the diff for everything except the few lines that need the reader's own eyes. It covers what only
they can judge: whether this is the right thing to build, whether the design is right, and whether the risk is worth it.
Correctness line by line belongs to code review by Claude and to the tests.

**The look and the tools aren't chosen yet. Until this file says how to make one, post the risk block without a video.**

## Whether to make one, and how long

Count decisions, not lines. A decision is a choice with a real alternative that the reader could want changed. The numbers
are starting points.

| The PR has | Video |
|---|---|
| Nothing to decide | None |
| One or two decisions | About 1 minute |
| A new design, a wide blast radius, or three or more decisions | 3 to 5 minutes, in chapters |
| More than 5 minutes' worth | Suggest splitting the PR first |

## What goes in it, in order

1. The risk block, in a sentence or two.
2. Each decision: what was chosen, what it was chosen over, and what it costs.
3. The lines to read, shown and explained. Pick the ones that are hard to undo or that other code builds on, such as
   database changes, permissions and main interfaces. Aim for under 50 lines, even in a huge PR.
4. For a one-way door, a direct question to the reader, with the alternatives that were rejected.
5. What it skipped, and what you aren't sure about.

## Who makes it

A fresh agent that didn't write the code, given the diff and the repository and not the author's summary. Everything the
video says should come from code it read or something it ran.
