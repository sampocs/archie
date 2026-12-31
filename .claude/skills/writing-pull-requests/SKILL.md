---
name: writing-pull-requests
description: Use when opening a pull request, writing or editing a PR description, or pushing changes that alter what an open PR does or how risky it is.
---

# Writing pull requests

The reader decides from the description how closely to review the change. Put this block first in every PR, below
any attribution at the top. Keep each line to one or two sentences and put further detail in the body:

```markdown
**Risk**
- **Review level: <Skim | Check | Read closely>.** <One-line reason.> Look at <the one to three files that matter, and what to look for>.
- **<Two-way | One-way> door.** <What undoing it takes, and what a revert leaves behind.>
- **Blast radius: <what could break or change>.** <Who or what is affected if it's wrong, and what isn't.>
```

## Review level

Use the first row that matches.

| Level | When |
|---|---|
| Read closely | One-way door, or it could break parts the PR isn't about, or it adds or changes stored data, logins, permissions, secrets or paid services |
| Check | It changes what the product does |
| Skim | Everything else, such as docs, or a fix to how something looks |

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
| A new design, a wide blast radius, or three or more decisions | A full video, 3 to 5 minutes, in chapters |
| More than 5 minutes' worth | Suggest splitting the PR first |

`video.md`, next to this file, has the rules for videos.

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

None yet. For a type without a recipe, make your best attempt from the table and tell the reader it's a first try. Add
the recipe only after they've reacted to a real PR of that type, and write down what they liked and didn't.

## Keep it true

- Work it out from the diff, not from the plan. Follow what calls the changed code before you write the blast radius.
- A bug you find while writing this gets fixed, or named in the body. It isn't a risk to list.
- Put what hasn't been tested in the body, under its own heading.
- When a later push changes any of the three, edit the block in the same turn.
