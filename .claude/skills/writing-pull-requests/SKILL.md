---
name: writing-pull-requests
description: Use when opening a pull request, writing or editing a PR description, or pushing changes that alter what an open PR does or how risky it is.
---

# Writing pull requests

The description and its video or screenshots should be all the reader needs. Everything visible fits on one screen, below
any attribution at the top:

```markdown
**Why:** <The problem, and what's different now. One to three sentences.>

**Risk:**
- **Review level:** <Light review | Normal review | Close review>. <Reason, in one short sentence.>
- **Door:** <Two-way | One-way>.
- **Blast radius:** <What could break or change.>

**Your call:** <Each decision or question that needs the reader, with the alternative, and anything they must do after merging. Otherwise "Nothing to decide.">

**Proof:** <The video, screenshots or test result. "What to show" below says which.>
```

Add these two only when they're needed:

- **Not sure about:** what wasn't tested, known weak spots, and what a revert leaves behind.
- **Background:** for a reader who'd be lost without it. Put it last and collapse it with `<details>`.

### Keep it short

1. Leave out a part with nothing to say, except Risk and Your call.
2. Don't describe what the code already shows. A note about one line goes in a comment on that line.
3. Every sentence helps the reader decide something. Cut the ones that don't.
4. Too long for one screen? Collapse the background, then ask whether the PR should be split.
5. When the PR changes, rewrite the description. Don't add updates at the bottom.

## Review level

Use the first row that matches.

| Level | When |
|---|---|
| Close review | One-way door, or it could break parts the PR isn't about, or it adds or changes stored data, logins, permissions, secrets or paid services |
| Normal review | It changes what the product does |
| Light review | Everything else, such as docs, or a fix to how something looks |

## Door

**One-way** if merging does something a revert can't take back: data deleted or rewritten, a migration that drops
something, messages sent to people, a public format or address others now rely on. **Two-way** if a revert, plus any
cleanup you name, gets you back.

## What to show

Ask two questions. They're separate: a risky PR can need no screenshots, and a safe one can need plenty.

**How much explaining does it need?** Count decisions, not lines. A decision is a choice with a real alternative that the
reader could want changed. The lengths are starting points.

| The PR has | Explain it with |
|---|---|
| Nothing to decide | Notes only |
| One or two decisions | A short video, about 1 minute |
| A new design, a wide blast radius, or three or more decisions | A full video, 2 to 4 minutes, in chapters |
| More than 5 minutes' worth | Suggest splitting the PR first |

`video.md`, next to this file, says how to make one.

**What changed?** That sets the proof. A PR that mixes types gets a piece from each.

| Change | Show |
|---|---|
| Look and layout | Before and after screenshots |
| Interaction or flow | A short screen recording |
| Backend logic | The big picture, then a code tour |
| Database or permissions | A table map, the decisions, how to undo it |
| Prompts or AI behavior | Before and after examples, eval scores |
| Speed or cost | Before and after numbers |
| Refactor | Old and new structure, proof that behavior is unchanged |
| Bug fix | The bug happening, the cause, then it fixed |
| Dependencies or config | Notes only, unless risky |

Proof comes from running the change, not from describing it. In a public repository, it shows invented data only.

### Recipes

A recipe says in detail how to show one type of change. Each is a file in `recipes/`, next to this file.

- Backend logic: `recipes/backend.md`. It fits database and permission changes too.

For a type without a recipe, make your best attempt from the table and tell the reader it's a first try. Add
the recipe only after they've reacted to a real PR of that type, and write down what they liked and didn't.

## Keep it true

- Work it out from the diff, not from the plan. Follow what calls the changed code before you write the blast radius.
- A bug you find while writing this gets fixed, or named under Not sure about.
- When a later push makes any part untrue, fix the description in the same turn.
