import type {
  AnswerSegment,
  AskEvent,
  LibraryCitation,
  WebCitation,
} from "./types";
import {
  applyEvent,
  chipText,
  EMPTY_LIVE,
  endOfStream,
  groupSections,
  handedOver,
  historyGroups,
  liveView,
  matchesChatQuery,
  relativeTime,
  rowPreview,
  thinkingLabel,
  unansweredState,
  type LiveAnswer,
} from "./sections";

const library = (
  overrides: Partial<LibraryCitation> = {},
): LibraryCitation => ({
  kind: "library",
  title: "Odd Lots",
  source_id: "s1",
  topic_primer_id: null,
  take_id: null,
  owner_kind: "source_text",
  start_seconds: null,
  quote: null,
  ...overrides,
});
const web: WebCitation = {
  kind: "web",
  title: "The Fed",
  url: "https://www.federalreserve.gov/x",
  quote: null,
};

describe("groupSections", () => {
  it("joins consecutive blocks with the same label and drops empty ones", () => {
    const segments: AnswerSegment[] = [
      {
        label: "library",
        text: "It buys bonds.",
        citations: [library({ start_seconds: 1880 })],
      },
      {
        label: "library",
        text: "Reserves sit at the Fed.",
        citations: [library({ start_seconds: 1880 })],
      },
      { label: "background", text: "  ", citations: [] },
      { label: "background", text: "Printing is shorthand.", citations: [] },
      { label: "web", text: "About $6.6T.", citations: [web] },
    ];

    expect(groupSections(segments)).toEqual([
      {
        label: "library",
        text: "It buys bonds. Reserves sit at the Fed.",
        citations: [library({ start_seconds: 1880 })],
      },
      { label: "background", text: "Printing is shorthand.", citations: [] },
      { label: "web", text: "About $6.6T.", citations: [web] },
    ]);
  });
});

describe("chipText", () => {
  it("names the item, with its time, Summary or Primer; a link shows its site", () => {
    expect(chipText(library({ start_seconds: 1880 }))).toBe("Odd Lots · 31:20");
    expect(chipText(library({ owner_kind: "source_summary" }))).toBe(
      "Odd Lots · Summary",
    );
    expect(
      chipText(
        library({ owner_kind: "topic_primer", title: "Monetary plumbing" }),
      ),
    ).toBe("Monetary plumbing · Primer");
    expect(chipText(library({ owner_kind: "take", title: "My take" }))).toBe(
      "My take",
    );
    expect(chipText(web)).toBe("federalreserve.gov");
  });
});

describe("applyEvent and liveView", () => {
  it("shows streaming text unlabelled until its block ends, then as a labelled section", () => {
    const events = [
      { type: "searching", kind: "library", query: "fed" },
      { type: "delta", block: 0, text: "It buys " },
      { type: "delta", block: 0, text: "bonds." },
    ] as const;
    const streaming = events.reduce(applyEvent, EMPTY_LIVE);

    expect(liveView(streaming)).toEqual({
      sections: [],
      streamingText: "It buys bonds.",
      thinking: null,
    });

    const finished = applyEvent(streaming, {
      type: "block",
      block: 0,
      label: "library",
      citations: [library()],
    });
    expect(liveView(finished).sections).toEqual([
      { label: "library", text: "It buys bonds.", citations: [library()] },
    ]);
    expect(
      applyEvent(finished, { type: "done", message_id: "m2" }).messageId,
    ).toBe("m2");
    expect(applyEvent(finished, { type: "error", message: "x" }).failed).toBe(
      true,
    );
  });

  it("labels the thinking row by the search running, until text arrives", () => {
    const live = applyEvent(EMPTY_LIVE, {
      type: "searching",
      kind: "web",
      query: "fed funds rate",
    });
    expect(liveView(live).thinking).toBe("Searching the web…");
    expect(
      liveView(applyEvent(live, { type: "delta", block: 0, text: "About" }))
        .thinking,
    ).toBeNull();
  });

  it("an editing event shows the drafting line and an edit event adds its proposal once", () => {
    const wire = {
      id: "p1",
      target_kind: "summary" as const,
      target_id: "s1",
      title: "Index funds",
      description: "Drop the fees idea",
      base_version: 1,
      before: {},
      after: {},
      status: "proposed" as const,
    };
    const drafting = applyEvent(EMPTY_LIVE, {
      type: "editing",
      target_kind: null,
    });
    expect(drafting.editing).toBe(true);

    const proposed = applyEvent(
      applyEvent(drafting, { type: "edit", ...wire }),
      { type: "edit", ...wire },
    );
    expect(proposed.proposals).toEqual([wire]);
    expect(proposed.editing).toBe(false);
    expect(liveView(drafting).thinking).toBe("Drafting an edit…");
    expect(liveView(proposed).thinking).toBe("Thinking");

    const searched = applyEvent(drafting, {
      type: "searching",
      kind: "library",
      query: "x",
    });
    expect(searched.editing).toBe(false);
    expect(searched.searching).toBe("library");
  });
});

describe("an announcement before a tool call", () => {
  // The server drops an uncited paragraph written before its own tool call (it isn't saved); showing it would put two
  // paragraphs above the proposal that merge, then lose one when the stored answer replaces the live one.
  it("leaves the live answer when the tool starts, so it reads as the stored answer will", () => {
    const events: AskEvent[] = [
      { type: "delta", block: 0, text: "I'll draft cards on staking." },
      { type: "block", block: 0, label: "background", citations: [] },
      { type: "drafting_cards" },
      { type: "delta", block: 1, text: "Here are five cards." },
      { type: "block", block: 1, label: "background", citations: [] },
    ];
    const live = events.reduce(applyEvent, EMPTY_LIVE);
    expect(liveView(live).sections).toEqual([
      { label: "background", text: "Here are five cards.", citations: [] },
    ]);
  });

  it("leaves too when it is a heading the server labels only after the tool starts", () => {
    const events: AskEvent[] = [
      { type: "delta", block: 0, text: "Here are some cards on staking:" },
      { type: "drafting_cards" },
      { type: "block", block: 0, label: "background", citations: [] },
      { type: "delta", block: 1, text: "Tick the ones to keep." },
      { type: "block", block: 1, label: "background", citations: [] },
    ];
    expect(
      liveView(events.slice(0, 2).reduce(applyEvent, EMPTY_LIVE)).streamingText,
    ).toBe("");
    const live = events.reduce(applyEvent, EMPTY_LIVE);
    expect(liveView(live).sections).toEqual([
      { label: "background", text: "Tick the ones to keep.", citations: [] },
    ]);
    expect(liveView(live).streamingText).toBe("");
  });

  it("stays for a web search, which the server keeps", () => {
    const events: AskEvent[] = [
      { type: "delta", block: 0, text: "Checking the news." },
      { type: "block", block: 0, label: "background", citations: [] },
      { type: "searching", kind: "web", query: "fed" },
    ];
    expect(
      liveView(events.reduce(applyEvent, EMPTY_LIVE)).sections,
    ).toHaveLength(1);
  });

  it("keeps a cited paragraph before a library search", () => {
    const events: AskEvent[] = [
      { type: "delta", block: 0, text: "It buys bonds." },
      { type: "block", block: 0, label: "library", citations: [library()] },
      { type: "searching", kind: "library", query: "bonds" },
    ];
    expect(
      liveView(events.reduce(applyEvent, EMPTY_LIVE)).sections,
    ).toHaveLength(1);
  });
});

describe("edit events for one target", () => {
  const base = {
    type: "edit" as const,
    target_kind: "summary" as const,
    target_id: "s1",
    title: "T",
    description: "D",
    base_version: 1,
    before: {},
    after: {},
    status: "proposed" as const,
  };

  it("supersedes the earlier proposed one, keeps other targets, and doesn't duplicate a repeated id", () => {
    const same = applyEvent(applyEvent(EMPTY_LIVE, { ...base, id: "a" }), {
      ...base,
      id: "b",
    });
    expect(
      same.proposals.map((proposal) => [proposal.id, proposal.status]),
    ).toEqual([
      ["a", "superseded"],
      ["b", "proposed"],
    ]);

    const other = applyEvent(applyEvent(EMPTY_LIVE, { ...base, id: "a" }), {
      ...base,
      id: "b",
      target_id: "s2",
    });
    expect(other.proposals.map((proposal) => proposal.status)).toEqual([
      "proposed",
      "proposed",
    ]);

    const repeated = applyEvent(applyEvent(EMPTY_LIVE, { ...base, id: "a" }), {
      ...base,
      id: "a",
    });
    expect(repeated.proposals).toHaveLength(1);
    expect(repeated.proposals[0].status).toBe("proposed");
  });
});

describe("card-set events", () => {
  const cardSet = (overrides: { id: string; status?: string }) => ({
    conversation_id: "k1",
    message_id: "m1",
    title: "JWT vs session tokens",
    cheat_sheet: "## The difference",
    cards: [{ kind: "concept", question: "Q?", answer: "A.", detail: [] }],
    status: "proposed",
    saved_source_id: null,
    kept: null,
    created_at: "x",
    updated_at: "x",
    change_seq: 1,
    ...overrides,
  });

  it("drafting_cards labels the row, and a cards event adds its set and stops drafting", () => {
    const drafting = applyEvent(EMPTY_LIVE, { type: "drafting_cards" });
    expect(drafting.draftingCards).toBe(true);
    expect(liveView(drafting).thinking).toBe("Drafting cards…");

    const proposed = applyEvent(drafting, {
      type: "cards",
      ...cardSet({ id: "a" }),
    });
    expect(proposed.draftingCards).toBe(false);
    expect(proposed.cardSets).toEqual([cardSet({ id: "a" })]);
  });

  it("text, a search, an edit draft and the end of the answer each stop drafting cards", () => {
    const drafting = applyEvent(EMPTY_LIVE, { type: "drafting_cards" });
    expect(
      applyEvent(drafting, { type: "delta", block: 0, text: "Here" })
        .draftingCards,
    ).toBe(false);
    expect(
      applyEvent(drafting, { type: "searching", kind: "library", query: "jwt" })
        .draftingCards,
    ).toBe(false);
    expect(
      applyEvent(drafting, { type: "editing", target_kind: null })
        .draftingCards,
    ).toBe(false);
    expect(
      applyEvent(drafting, { type: "done", message_id: "m2" }).draftingCards,
    ).toBe(false);
    expect(
      applyEvent(drafting, { type: "error", message: "x" }).draftingCards,
    ).toBe(false);
    expect(endOfStream(drafting).draftingCards).toBe(false);
  });

  it("a newer set replaces the still-proposed ones, leaves a saved one, and a repeated id isn't added twice", () => {
    const withSaved = applyEvent(EMPTY_LIVE, {
      type: "cards",
      ...cardSet({ id: "saved", status: "saved" }),
    });
    const two = applyEvent(
      applyEvent(withSaved, { type: "cards", ...cardSet({ id: "a" }) }),
      {
        type: "cards",
        ...cardSet({ id: "b" }),
      },
    );
    expect(two.cardSets.map((set) => [set.id, set.status])).toEqual([
      ["saved", "saved"],
      ["a", "replaced"],
      ["b", "proposed"],
    ]);

    const repeated = applyEvent(
      applyEvent(EMPTY_LIVE, { type: "cards", ...cardSet({ id: "a" }) }),
      {
        type: "cards",
        ...cardSet({ id: "a" }),
      },
    );
    expect(repeated.cardSets.map((set) => [set.id, set.status])).toEqual([
      ["a", "proposed"],
    ]);
  });
});

describe("card-changes events", () => {
  const cardChanges = (overrides: { id: string; status?: string }) => ({
    conversation_id: "k1",
    message_id: "m1",
    item_kind: "source",
    item_id: "s1",
    title: "JWT vs session tokens",
    description: "Split the card in two",
    changes: [
      {
        change: "new",
        card_id: null,
        kind: "concept",
        question: "Q?",
        answer: "A.",
        detail: [],
        before: null,
        base_version: null,
      },
    ],
    status: "proposed",
    kept: null,
    applied: null,
    created_at: "x",
    updated_at: "x",
    change_seq: 0,
    ...overrides,
  });

  it("drafting them shows as editing, and the card_changes event adds the proposal and stops it", () => {
    const drafting = applyEvent(EMPTY_LIVE, {
      type: "editing",
      target_kind: null,
    });
    const proposed = applyEvent(drafting, {
      type: "card_changes",
      ...cardChanges({ id: "a" }),
    });
    expect(proposed.editing).toBe(false);
    expect(proposed.cardChanges).toEqual([cardChanges({ id: "a" })]);
    expect(liveView(proposed).thinking).toBe("Thinking");
  });

  it("newer card changes replace the still-proposed ones, leave an applied one, and a repeated id isn't added twice", () => {
    const withApplied = applyEvent(EMPTY_LIVE, {
      type: "card_changes",
      ...cardChanges({ id: "done", status: "applied" }),
    });
    const two = applyEvent(
      applyEvent(withApplied, {
        type: "card_changes",
        ...cardChanges({ id: "a" }),
      }),
      {
        type: "card_changes",
        ...cardChanges({ id: "b" }),
      },
    );
    expect(
      two.cardChanges.map((changes) => [changes.id, changes.status]),
    ).toEqual([
      ["done", "applied"],
      ["a", "replaced"],
      ["b", "proposed"],
    ]);

    const repeated = applyEvent(
      applyEvent(EMPTY_LIVE, {
        type: "card_changes",
        ...cardChanges({ id: "a" }),
      }),
      {
        type: "card_changes",
        ...cardChanges({ id: "a" }),
      },
    );
    expect(
      repeated.cardChanges.map((changes) => [changes.id, changes.status]),
    ).toEqual([["a", "proposed"]]);
  });

  it("leaves card sets and edits alone", () => {
    const withSet = applyEvent(EMPTY_LIVE, {
      type: "cards",
      id: "cs",
      conversation_id: "k1",
      message_id: "m1",
      title: "T",
      cheat_sheet: "",
      cards: [],
      status: "proposed",
      saved_source_id: null,
      kept: null,
      created_at: "x",
      updated_at: "x",
      change_seq: 0,
    });
    const after = applyEvent(withSet, {
      type: "card_changes",
      ...cardChanges({ id: "a" }),
    });
    expect(after.cardSets.map((set) => set.status)).toEqual(["proposed"]);
  });
});

describe("thinkingLabel", () => {
  const live = (overrides: Partial<LiveAnswer>): LiveAnswer => ({
    ...EMPTY_LIVE,
    ...overrides,
  });

  it("reads Thinking from send until text streams, then hides", () => {
    expect(thinkingLabel(EMPTY_LIVE, false)).toBe("Thinking");
    expect(thinkingLabel(EMPTY_LIVE, true)).toBeNull();
  });

  it("names the tool running, even after text has streamed", () => {
    expect(thinkingLabel(live({ searching: "library" }), true)).toBe(
      "Searching your library…",
    );
    expect(thinkingLabel(live({ editing: true }), true)).toBe(
      "Drafting an edit…",
    );
    expect(thinkingLabel(live({ draftingCards: true }), true)).toBe(
      "Drafting cards…",
    );
  });

  it("says Still answering… while waiting, whatever else is set", () => {
    expect(thinkingLabel(live({ waiting: true }), false)).toBe(
      "Still answering…",
    );
    expect(thinkingLabel(live({ waiting: true }), true)).toBe(
      "Still answering…",
    );
  });

  it("hides once the answer is done or failed, whatever was running", () => {
    expect(thinkingLabel(live({ messageId: "m2" }), false)).toBeNull();
    expect(
      thinkingLabel(live({ failed: true, draftingCards: true }), false),
    ).toBeNull();
  });
});

describe("relativeTime and rowPreview", () => {
  const now = new Date(2026, 10, 6, 15, 0);

  it("reads like the mock: minutes, hours, Yesterday, weekday, then a date", () => {
    expect(relativeTime(new Date(2026, 10, 6, 14, 55).toISOString(), now)).toBe(
      "5m",
    );
    expect(relativeTime(new Date(2026, 10, 6, 13, 0).toISOString(), now)).toBe(
      "2h",
    );
    expect(relativeTime(new Date(2026, 10, 5, 9, 0).toISOString(), now)).toBe(
      "Yesterday",
    );
    expect(relativeTime(new Date(2026, 10, 3, 9, 0).toISOString(), now)).toBe(
      "Tue",
    );
    expect(relativeTime(new Date(2026, 9, 2, 9, 0).toISOString(), now)).toBe(
      "Oct 2",
    );
  });

  it("previews the last answer's first line after its source label, and background text bare", () => {
    const background: AnswerSegment[] = [
      {
        label: "background",
        text: "Apple's buybacks run about $90B.\nMore.",
        citations: [],
      },
    ];
    expect(rowPreview(background)).toBe("Apple's buybacks run about $90B.");
    const fromLibrary: AnswerSegment[] = [
      {
        label: "library",
        text: "Buybacks shrink the share count.",
        citations: [library()],
      },
    ];
    expect(rowPreview(fromLibrary)).toBe(
      "Your library: Buybacks shrink the share count.",
    );
    expect(
      rowPreview([
        { label: "background", text: "- A higher **term premium**, *not* [growth](https://example.com/a), 2 * 3", citations: [] },
      ]),
    ).toBe("A higher term premium, not growth, 2 * 3");
    expect(rowPreview([])).toBe("");
  });
});

describe("endOfStream", () => {
  it("makes an answer whose stream closed without done or error wait, not fail", () => {
    const live = { ...EMPTY_LIVE, searching: "web" as const };
    expect(endOfStream(live)).toEqual({
      ...EMPTY_LIVE,
      waiting: true,
      searching: null,
    });
  });

  it("an error event still fails at once", () => {
    const live = applyEvent(EMPTY_LIVE, { type: "error", message: "x" });
    expect(live.failed).toBe(true);
    expect(live.waiting).toBe(false);
  });

  it("leaves a finished or failed answer alone", () => {
    const done = { ...EMPTY_LIVE, messageId: "a1" };
    expect(endOfStream(done)).toBe(done);
    const failed = { ...EMPTY_LIVE, failed: true };
    expect(endOfStream(failed)).toBe(failed);
  });
});

describe("handedOver", () => {
  const question = { id: "q1", role: "user" };
  const answer = { id: "a1", role: "assistant" };

  it("is true once the question and the complete answer are pulled", () => {
    const pending = {
      userMessageId: "q1",
      live: { ...EMPTY_LIVE, messageId: "a1" },
    };
    expect(handedOver(pending, [question, answer])).toBe(true);
  });

  it("is false while only the question has been pulled", () => {
    const pending = {
      userMessageId: "q1",
      live: { ...EMPTY_LIVE, messageId: "a1" },
    };
    expect(handedOver(pending, [question])).toBe(false);
  });

  it("is true for a failed stream once a later assistant row exists", () => {
    const pending = {
      userMessageId: "q1",
      live: { ...EMPTY_LIVE, failed: true },
    };
    expect(
      handedOver(pending, [question, { id: "a9", role: "assistant" }]),
    ).toBe(true);
  });

  it("is true for a waiting stream once a later assistant row exists, false before", () => {
    const pending = {
      userMessageId: "q1",
      live: { ...EMPTY_LIVE, waiting: true },
    };
    expect(
      handedOver(pending, [question, { id: "a9", role: "assistant" }]),
    ).toBe(true);
    expect(handedOver(pending, [question])).toBe(false);
  });

  it("is false for a failed stream with no assistant row after the question", () => {
    const pending = {
      userMessageId: "q1",
      live: { ...EMPTY_LIVE, failed: true },
    };
    expect(
      handedOver(pending, [{ id: "a0", role: "assistant" }, question]),
    ).toBe(false);
  });
});

describe("unansweredState", () => {
  const now = Date.parse("2026-11-11T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const answer = { role: "assistant", createdAt: ago(0) };

  it("is waiting for a trailing question under 3 minutes old", () => {
    expect(
      unansweredState([{ role: "user", createdAt: ago(179_000) }], now),
    ).toBe("waiting");
  });

  it("is failed for a trailing question 3 minutes old or more", () => {
    expect(
      unansweredState([{ role: "user", createdAt: ago(180_000) }], now),
    ).toBe("failed");
  });

  it("is null once the question has an answer, and for an empty chat", () => {
    expect(
      unansweredState([{ role: "user", createdAt: ago(1000) }, answer], now),
    ).toBeNull();
    expect(unansweredState([], now)).toBeNull();
  });
});

describe("historyGroups", () => {
  // Sun Nov 15 2026, 9:30am local.
  const now = new Date(2026, 10, 15, 9, 30);
  const chat = (id: string, at: Date) => ({
    conversation: { id, title: id, updatedAt: at.toISOString() },
    lastAnswer: null,
  });
  const keys = (items: ReturnType<typeof chat>[]) =>
    historyGroups(items, now).map((group) => [
      group.key,
      group.items.map((item) => item.conversation.id),
    ]);

  it("puts midnight today in Today and a minute before it in This week", () => {
    expect(
      keys([
        chat("midnight", new Date(2026, 10, 15, 0, 0)),
        chat("lateLastNight", new Date(2026, 10, 14, 23, 59)),
      ]),
    ).toEqual([
      ["today", ["midnight"]],
      ["week", ["lateLastNight"]],
    ]);
  });

  it("keeps 6 days back in This week and moves 7 days back to Earlier", () => {
    expect(
      keys([
        chat("six", new Date(2026, 10, 9, 0, 0)),
        chat("seven", new Date(2026, 10, 8, 23, 59)),
      ]),
    ).toEqual([
      ["week", ["six"]],
      ["earlier", ["seven"]],
    ]);
  });

  it("keeps the given order within a group and leaves empty groups out", () => {
    expect(
      keys([
        chat("newer", new Date(2026, 10, 15, 9, 0)),
        chat("older", new Date(2026, 10, 15, 8, 0)),
      ]),
    ).toEqual([["today", ["newer", "older"]]]);
    expect(keys([])).toEqual([]);
  });
});

describe("matchesChatQuery", () => {
  const item = {
    conversation: {
      title: "JWT vs session tokens",
      updatedAt: "2026-11-15T00:00:00Z",
    },
    lastAnswer: {
      segments: JSON.stringify([
        {
          label: "background",
          text: "A refresh token renews access.",
          citations: [],
        },
      ]),
    },
  };

  it("matches the title or the preview, ignoring case; a blank query matches", () => {
    expect(matchesChatQuery(item, "jwt")).toBe(true);
    expect(matchesChatQuery(item, "REFRESH")).toBe(true);
    expect(matchesChatQuery(item, "  ")).toBe(true);
    expect(matchesChatQuery(item, "zzqx")).toBe(false);
    expect(matchesChatQuery({ ...item, lastAnswer: null }, "refresh")).toBe(
      false,
    );
  });

  it('ignores the source label, so "library" does not match every chat', () => {
    const labeled = {
      ...item,
      lastAnswer: {
        segments: JSON.stringify([
          { label: "library", text: "Reserves sit at the Fed.", citations: [] },
        ]),
      },
    };
    expect(matchesChatQuery(labeled, "library")).toBe(false);
    expect(matchesChatQuery(labeled, "reserves")).toBe(true);
  });
});
