# Backend logic

Status: Sam liked this on PR 167 as a starting point. Tune it as reactions come in.

A video in four chapters, 2 to 4 minutes. `video.md` has the rules for the talk and the tools.

| Chapter | On screen |
|---|---|
| **The idea** | One picture of the system before and after, with the new piece appearing as it's named |
| **The decisions** | A numbered card per decision on the left (instead of, gain, price, verdict), with the picture reacting on the right. The one the reader should think about says "Your call" |
| **The code** | About ten lines at a time. Show the whole piece, then dim everything but the lines being talked about. A label ties each piece to its decision |
| **Your call** | What was checked and what wasn't, then one question and the steps after it |

- **The picture matches the change.** A table map for permissions, a list or timeline for a flow, boxes and arrows for
  where data goes. Change the picture when a decision is about something else.
- **Order the code by the story**, not by file. Start where it runs from.
- **Moved code:** show a few removed lines, how many more went with them, and what replaced them.
- **Glosses:** put plain words beside names the reader has to judge, such as a list of tables.

## What Sam said

- Liked: the decisions first, then a code tour that feels like reviewing. Visuals that build up as they're explained.
- Didn't: two voices taking turns (clunky, and not every point needs a question), a fast terminal demo with no takeaway,
  large blocks of code at once, and code whose purpose isn't clear.
