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

## Video

Some PRs also get a short review video. `video.md`, next to this file, says which ones and what goes in it.

## Keep it true

- Work it out from the diff, not from the plan. Follow what calls the changed code before you write the blast radius.
- A bug you find while writing this gets fixed, or named in the body. It isn't a risk to list.
- Put what hasn't been tested in the body, under its own heading.
- When a later push changes any of the three, edit the block in the same turn.
