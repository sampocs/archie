# The review video

A video replaces reading the diff for everything except the few lines that need the reader's own eyes. It covers what only
they can judge: whether this is the right thing to build, whether the design is right, and whether the risk is worth it.
Correctness line by line belongs to code review by Claude and to the tests.

`SKILL.md` says which PRs get one and how long it runs.

**The look and the tools aren't chosen yet. Until this file says how to make one, explain the PR in notes instead.**

## What goes in it, in order

1. Why, and the risk, in a few sentences.
2. Each decision: what was chosen, what it was chosen over, and what it costs.
3. The lines to read, shown and explained. Pick the ones that are hard to undo or that other code builds on, such as
   database changes, permissions and main interfaces. Aim for under 50 lines, even in a huge PR.
4. For a one-way door, a direct question to the reader, with the alternatives that were rejected.
5. What it skipped, and what you aren't sure about.

## Who makes it

A fresh agent that didn't write the code, given the diff and the repository and not the author's summary. Everything the
video says should come from code it read or something it ran.
