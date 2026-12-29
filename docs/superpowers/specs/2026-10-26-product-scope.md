# Second Brain: Product Scope (v1)

> Working name is TBD: **Carl**, **Archie**, **Gary**, or **Ralph**. This doc says "Carl."
> Status: product scope only. Data sources, UI, and architecture come in later phases (see [Roadmap](#roadmap)).

## Why

I consume a lot of podcasts, newsletters, threads, and books, but it doesn't compound. Every episode feels new because there's nothing for it to attach to. The goal is **level 2 knowledge** across subjects I choose: enough to hold a real conversation with a stranger at a poker table.

| Level | Meaning |
|---|---|
| 1. Foreign | The vocabulary itself is unfamiliar |
| **2. Conversational** | **Can discuss it: the vocabulary, how it works, the players, rough numbers, current debates, and a take of my own. This is the target.** |
| 3. Expert | Needs hands-on experience and the knowledge that only comes from doing the work |

The core problem is **integration, not consumption**. Carl turns what I already consume into connected knowledge I can recall, and fills the foundational gaps that make content hard to follow.

## Principles

- **Mobile only.** I consume almost everything on my phone.
- **App-first, with chat inside it.** Structured screens for reviewing and browsing, plus chat for questions.
- **Foundations over facts.** Background knowledge (primers) matters more than one-off facts from an episode.
- **Calm.** One notification a day at most. Nothing should feel like homework.
- **Built for me, publishable to others.** I'm the main user. It ships on the App Store because TestFlight builds expire. Sign-in is Sign in with Apple only (Google can be added later). Other people can sign in too, but only whitelisted emails use my API keys, and everyone else brings their own. Onboarding friction for other users is acceptable. (Decided 2026-11-02.)
- **One reading voice.** Everything Carl writes (summaries, primers, Pulse, chat, card explanations) uses one style tuned to what I find easiest to read.

## Getting content in

1. **Share sheet** from any app (Podcasts, Spotify, YouTube, Safari, Substack, X):
   - **Mark as done**: optional "how far did you get?" (Skimmed / All of it) plus an optional typed or voice note on what was confusing, and **Make cards** (off by default): ticked, Save asks **Make cards now** (opens Archie, which reads the link and then opens the chat that proposes them) or **Later, on Today** (once the summary is written, Today's Cards waiting banner opens that chat).
   - **Add to queue**: optional "Queue the primer too" (e.g. a spoiler-free primer for a book).
   - **Books** are added by title (the ＋ sheet) or by sharing a Goodreads book link, as **Reading** or **Done**; see `2026-11-10-books-design.md`. A book is one item for its whole life and has no transcript: Archie looks the book up and writes from what the model knows.
   - **PDFs** are added by link and read like an article. A scanned, locked or very large (over 30 MB) one says it couldn't be read.
2. **Notes import**: years of existing notes become library items and go through the same processing. A note in the Today refresher ends with **Mark as done** (no cards) or **Make cards** (an Ask chat shapes them); offline, the cards wait on Today's banner until I'm back. See `2026-11-21-offline-make-cards-design.md`.
3. **Claude chats**: a chat had in Claude, shared as a link (Share in Claude → Archie, or pasted into Add), is imported into Ask as an ordinary chat, so Make cards, Update cards and follow-up questions work on it as on a chat started in Archie. See `2026-12-18-claude-chat-import-design.md`.
4. **Newsletter ingest** (for Pulse): newsletters arrive automatically, e.g. through a forwarding address. Archie loads each allowed newsletter's images once (discarding them), so the sender sees the subscription as read and keeps sending.

## Processing each source

Every source the user consumes goes through:

1. **Get the transcript or text**
2. **Summarize it**: the gist, key ideas, and numbers worth knowing, with timestamps where the source has them
3. **Categorize it**: place it under a domain → topic, creating the topic if it's new
4. **Tag it**: topics and **key concepts**. Concepts are recorded now so knowledge scoring can be added later without reprocessing.
5. **Build a primer**: the background this source assumes
6. **Generate review cards**
7. **Link it to related library items**

## Content states

| State | Meaning | Processing |
|---|---|---|
| **Queued** | I want to consume it | Primer reached from the item, or queued as its own entry |
| **Inbox** | Ingested automatically (newsletters), not seen yet | Indexed and searchable in chat, labeled unread. No cards |
| **Briefed** | Headline seen in Pulse | Counts as awareness only. No long-term cards |
| **Consumed** | Finished it, or tapped "Go deeper" | Full processing |

## Organization

- **Domains → Topics.** A short list of broad domains (AI, Macro, Crypto, Startups, Finance, History…), with unlimited topics underneath. Carl creates topics automatically, and I can add my own ("I want to understand how the Fed works").
- **Tags** (topics and concepts) on everything, for search and filters.

## Screens

Tab bar: **Today · Review · Library · Ask · Settings**, every tab the same size, with Today first; the app opens on Today. Settings holds the newsletter address, one list (Review, Topics, Removed topics, Blocked senders) and sign-out.

### The same everywhere (decided 2026-12-28)
- **Deleting one thing** (an item, a card, a chat, a saved post) goes at once with Undo. Deleting something that holds others (a collection, a take) asks first.
- **Holding a row opens its menu** in every list; swipes are shortcuts.
- **Web pages open in Safari.** Podcasts, videos and posts open in their own apps. Confirming a newsletter signup opens Safari too, and the email is deleted when I come back.
- **One word per action:** Mark as done (and Done for the state), Snooze, Add to queue, Remove card, Mark as read, Create primer. "Archie" is not used as a label for what it wrote.
- **The main button is on the right** of a pair. A sheet that saves nothing has a small Done at the top right.
- **Rows tint when pressed.** The › arrow is only for rows in Settings.

### Today
- **Pulse brief** (see below): a preview card that opens the brief
- **Review**: number of cards due and estimated time
- **Up next**: the top of my queue

### Library
- Two sides, switched by two large titles at the top: **Library** (things to learn from) and **Collections** (just-for-fun posts saved to find again).
- **Library side**: a search bar over four filters, **Queued · Everything · Favorites · Takes**, which all fit across the screen, opening on Queued. Everything lists all of it (queued, in progress, consumed, inbox and primers); a dropdown at its top right narrows it to one status (Reading, Done, Inbox, Primers) or one domain.
- **Favorites**: a ★ on any library item (item page navbar, a gold ★ on its row), newest star first, swipe or hold to unstar.
- **Books**: Reading is one of the statuses in Everything's dropdown. Adding a book queues a spoiler-free primer in Up next. "Mark as done" (with optional thoughts) moves the book to Done, goes back to the page before it, and writes a web-researched refresher plus cards from the thoughts. Some cards can start later (a card's availability date keeps it out of reviews until then). A one-off bootstrap import turned my three old book-notes docs into Finished books with hand-tuned cards. See `2026-11-10-books-design.md`.
- **Item page**: gist, key ideas, numbers (timestamped), my reaction or notes, related items, the cards it produced, and an "Ask Carl about this" bar. A bar pinned to the bottom holds the two most-used actions in one place on every kind: "Open original ↗" for an item with a web page (an article, video, podcast, X post, a newsletter's web version) and, while it's queued, "Mark as done" on the right. The primer opens from the ••• menu ("Primer · N min", or "Create primer" for a newsletter), on a page of its own; a book and a topic show theirs as a button on the page. Notes, chat items and books keep their own layouts.
- **Topics page**: Settings → Topics lists domains → topics with how many items each has; tap a topic to open it, hold it for its menu, or add one.
- **Collections side**: just-for-fun scrapbooks saved from the add sheet's or share sheet's "Add to collection" (a dropdown preselected to the last one used, ＋ New collection…), shown as one compact list, alphabetical, each with a small thumbnail made of its newest pictures (up to four, always filling the square; its first letter when it has none) and its count (long-press to rename or delete). A search above the list covers every saved post: caption, author, note, link and collection name. A collection page has its name and count on top, with ＋ to save a link into it, over a feed of posts in compact rows, so several fit on screen (small thumbnail, who posted it, where it's from, date saved, shortened caption, note) that open the original; posts never appear in the Library side, its search, Topics, Today, Pulse, Ask or the pipeline. **Takes**: opinions and talking points written in the take editor (from the add sheet's "Write a take ›" or the Takes empty state), dictated with the keyboard mic, with an optional **Clean it up** (Archie turns it into a one-line thesis, main points and an answered objection, using only the owner's words; the raw text is kept and shown under "See what you said"). Every save that changes the body makes a dated version (Earlier versions, Restore this version). The Takes filter lists them by last update with All · Opinions · Talking points chips. Each take gets 2–4 review cards graded against the owner's wording, rewritten on each new version, reviewable at once and shown in Review as "Your take". Takes aren't filed, searchable or in Ask.

### ＋ (Add)
The ＋ in the Library header opens the add sheet: the same Mark as done / Add to queue / Add to collection choices as the share sheet.

### Review
- **Open recall only.** No multiple choice, because it gives away the answer.
- Answer by **typing or voice**. Voice goes through Groq Whisper with the card as vocabulary; the mic is hidden offline. While dictating, here or in a chat, **✕** throws the recording away and keeps what was in the box. The mic is the dark button until there is an answer, then ↑ is; **Show answer** is plain text beside it, shown only while the box is empty. **Remove card** is in the ••• menu at the top.
- **Graded on the idea, not the wording**, with three outcomes: *got it / partly / missed*. Grading is Haiku. After 3 seconds, on an error, or offline, the screen shows the model answer and I grade myself.
- **A short answer plus detail.** Each card has a short graded answer and 0-3 detail lines, shown after answering and never graded; the grader grades only the answer.
- **I can always override** a grade ("actually I knew that").
- *Partly* and *missed* show a short explanation of what was missing.
- **After a grade**: **Edit card** opens the card's page and its chat. Saving an edit there returns straight to the session, showing the new wording. **Remove card** removes the card and moves on. **All N cards** (shown when the card's item has more than one) opens a sheet over the session listing that item's cards, the current one marked "This card": tap one to edit it on its page, swipe to remove it, or **Edit these in chat** to change several in a chat about the item (or, for chat cards, the chat they came from); each comes back to the sheet. Removing the current card there counts as Remove card when the sheet closes. (The earlier "What I care about…" rewrite was removed from the session on 2026-11-19.)
- Swiping a card away as "don't care" removes it and teaches Carl what not to generate.
- **Spaced repetition** (FSRS) schedules cards from my answers and runs on the phone. Fast, correct answers mean I see the card less often.
- **Days are the smallest unit.** A card is due, or starts, for the whole of its day on the phone's own calendar, so a day's cards are all there from the morning and none turn up later in the day.
- **Extra practice only brings cards sooner.** Reviewing ahead or practising a topic never pushes a card's due date later.
- **Cards only after Done, through a chat (decided 2026-12-21).** Adding an article, post, video, podcast or newsletter makes no cards. Marking it done offers **Make cards** (unticked by default since 2026-12-28): ticked, Save opens an Ask chat about it that proposes its cards, which I shape and save onto it; offline they wait on Today's banner. Finishing from the item's page goes back to the page before it. A done item without cards offers Make review cards in its ••• menu. Books and notes keep their own flows. See `2026-12-21-cards-after-done-design.md`.
- **When cards join reviews**: a source's cards join once it's consumed. Foundation cards come from primers and topic primers and join once the primer is opened; a primer in the queue counts only once it is marked done, so a peek at it releases nothing. A source with none shows "No cards for this".
- **Takes beside cards (decided 2026-12-28).** A card is a fact to remember; a take is an opinion I may hold. Make cards proposes both in one list, everything visible at once: **Cards** start ticked, **Takes** start unticked (about three at most, none from a piece that argues nothing) unless I asked for one, a shaky claim carries a short flag, and one **Save 3 cards, 2 takes** keeps what's ticked. A row can be made the other kind, and "also add a take on X" in the chat adds one. **One take per idea**: a take that matches one I hold adds its reasons to it, unless I make it new. A take's page is the claim, my reasons, a **Counterpoint**, **Facts for and against** (looked up on the web after each save, each with its source) and **From**, the items that fed it; an item's page lists its takes. Takes make no review cards and have no kinds. See `2026-12-28-cards-and-takes-design.md`.
- **Order within a session**: foundation cards from primers first, then mechanisms, then rough numbers. Trivia is avoided.
- **Cards per day** (default 20; 10–50 in steps of 5, or Off, in Settings → Review) caps a day's due session so a big day (a finished book, several podcasts) doesn't turn into a skipped one. Nothing is rescheduled: due cards past the cap stay due and lead the next day's session, picked most overdue first with 5 slots kept for new cards. Today's review counts as done once today's set is; the rest are a "Keep going" tap away, and reminders count at most the cap.
- **Keep going past today**: once the due cards are done, I can review ahead or practice a topic or source.
- **Works offline**: reviews, reading and capture all work without signal, for example on a plane, and sync when I'm back online.

### Carl (chat)
> Shipped in M7 as **Ask**; see `2026-11-06-m7-search-ask-design.md`: saved, synced chats; answer labels per paragraph from citations; Make a card (since replaced by Make cards, offered once under the latest answer and never in a chat about a review card: a cheat sheet and cards saved as a Chat item; see `2026-11-09-chat-cards-design.md`. While a set is still open, the latest answer offers **Update cards** instead, beside that set's **Save N** so keeping it as it is needs no scroll back up: Ask re-proposes the set with every kept card the chat since didn't touch copied as it was, new cards for new ideas, and the cards the chat called unimportant left out); no web search toggle (Ask searches the web only for what the library and settled knowledge can't answer, or when asked); "Ask about this" in the ••• menus; Sonnet 5.5 with `between_tools` thinking; `text-embedding-3-small` embeddings; items indexed as soon as their text is fetched. Edit through chat shipped too; see `2026-11-08-chat-edits-design.md`: Ask proposes edits to summaries, primers, topic primers, takes and cards, the owner taps Apply (Undo after), every change is a version with Restore, and Archie's rewrites never replace an owner-chosen version. Changes to several of an item's cards at once (split a card, merge two, add a card on X to this item, "make another card" in a card's chat) come as one **card-changes** proposal on that source, take or topic: each row edited, new or removed with a Keep tick, Apply K applies the kept rows together (an edited card keeps its review history) and Undo reverts them together; see `2026-12-16-card-changes-design.md`.

- Ask about anything in the library, including unread inbox items. Answers cite sources.
- Explains things in plain language and adds context ("is $400B a lot?").
- **Library first, then background, then the web.** Answers come from my library where possible, fill gaps from general knowledge, and search the web when needed (recent events, fast-changing facts) or when I ask ("look it up," or a toggle). Each part is labeled: *your library* / *background* / *web*, with links.
- **Edit through chat**: e.g. "remove this bullet from the summary." Edits create a new version, so the original is always kept and can be restored.
- Turns any answer into a card.
- Can be asked by date: when I saved or got something ("what did Morning Brew say on Tuesday?", "summarize this week's newsletters") or when it came out ("articles published this year"). Articles and episodes keep both dates; a newsletter's are the same day. Days are the phone's.
- Can be opened from any primer or item page, already knowing what I'm looking at.

## Primers

- **Always built** for every consumed or queued source, and always available on the item page.
- **A resource, not a task.** Reached from the item, or queued as its own queue entry (from "Queue the primer" in the item's ••• menu, or when adding it). Newsletters get one on request. Topic primers live on their topic page, with an unread dot in Settings → Topics.
- Written for a smart beginner: friendly, short (~5–8 min), no assumed jargon, spoiler-free for books and shows.
- v1 detects gaps from **my stated reaction plus what is or isn't already in my library**. There's no knowledge scoring yet.

## Cards

- Carl proposes **3–5 cards per consumed source** in a chat once it's done, focused on concepts, mechanisms ("why does X cause Y"), and **rough numbers** ("~1 GW," not "1.07 GW").
- **Every card stands on its own (decided 2026-12-28).** The question holds all the context, so it never says "the author", "the article" or anything else I'd have to look up. A contested opinion isn't a card at all: its undisputed part is, and the opinion is a take.
- Cards are generated **regardless of what I already know**. Reviews take care of that.
- **Educational content only (decided 2026-10-31).** Entertainment, like a sports interview or banter, gets a summary and no cards. Educational parts of any show still get cards, e.g. NFL play schemes or how NFL contracts work. Carl decides per source, and per section within long episodes.
- **Calibration before launch**: from imported notes, pick ~10 examples, mark what I'd actually want to be quizzed on, and adjust card generation until it matches.

## Reading voice

- Before launch, Carl writes the same primer and summary in a few styles. I pick the easiest to read and refine it, and the result becomes a **style guide** applied to everything Carl writes.
- One voice in v1. A setting to change it can come later.

## Pulse (keeping up with the news)

The goal is to know the water-cooler topics in about 2 minutes, without reading every newsletter.

- Newsletters are ingested automatically into the **Inbox**.
- **The brief** sits at the top of Today as a preview card. It is rolling: it is rewritten in the background whenever a newsletter finishes processing, so it is ready (and works offline) when I open Today. One brief is open at a time.
- It covers **every unbriefed newsletter since the last Done**, however old, with no time window. Skipping three days (or three weeks) still produces one ~2-minute brief, kept short by ranking.
- **News newsletters are split into stories** and grouped by domain. Domains are ordered by their top story, and stories within a domain by importance. Up to 10 stories are shown in full (a headline plus 2-3 lines on what happened and why it matters); the rest are one-liners under "Also happening."
- **Essays are never split.** They are listed at the end under "Worth reading" (sender, subject, a one-line pitch, and a "Add to queue" link) so several can be compared before choosing.
- **A story's page** has a longer detail paragraph and "Covered by": the newsletters that reported it, each opening its item page. Stories are awareness only: they never become library items or cards. Going deeper on a newsletter is the way to keep something.
- **Mark as done marks exactly the newsletters shown as briefed** and closes the brief. Anything that arrived while I was reading starts the next one.
- One LLM call groups, ranks and writes each update; there are no embeddings yet (Search + chat, M7).

## Notifications

- **One daily notification, for card reviews only**, at a time I choose: 8:30 PM by default, sent only when cards are due, set in Settings → Review reminder. It is a local notification only.
- No notifications for Pulse, primers, or reading check-ins.

## Out of scope for v1

- **Proactive feed** (v2): Carl finds new material to consume, ranked by my gaps. It reuses the Pulse and processing pipeline.
- **Knowledge scores and tier labels** (Foreign / Familiar / Conversational per topic). Concepts are captured now so scoring can be added later.
- **Growth vs. interest focus pins.**
- **Card selection for very large decks** (thousands of cards) beyond standard spaced repetition.
- Web or desktop clients, and Obsidian. A one-way markdown export could come later if I want a desktop view.

## Roadmap

1. **Product scope**: this doc.
2. **De-risk**: spike the big unknowns before committing to a design.
   - Podcast transcripts: Spotify links, Apple Podcasts links, and podcasts with no published transcript
   - YouTube transcripts
   - Reading X posts and threads without the expensive official API
   - Newsletter ingest (forwarding address vs. Gmail access) and paywalled Substack content
   - ~~Books, which have no transcript~~ Resolved: a book is added by title or Goodreads link and written from what the model knows plus web research; see `2026-11-10-books-design.md`
   - Importing my existing notes (format and source TBD)
   - iOS share sheet: probably requires a native app (or Expo/React Native), because a web app can't easily appear in the iOS share sheet
   - Answer grading quality: Jev (or similar) on real answers to real cards
   - Story grouping for Pulse: likely text embeddings plus clustering, with an LLM merging borderline cases. The same embeddings would also power Library search, chat retrieval, and related-item links
   - Voice answers: speech-to-text on device vs. through an API
3. **Finalize the product**: the exact interface, down to styling, plus the reading voice.
4. **Technical spec and backend**, then build.
