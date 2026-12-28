import {
  allKept,
  cardSetBlock,
  cardSetChoice,
  cardSetValues,
  choiceLine,
  hasCheatSheet,
  keptIndices,
  opensByGoingBack,
  pickRows,
  picksOf,
  saveLabel,
  savedToast,
  shownCardSetStatus,
  startingPicks,
  storedChoice,
  ticksOf,
  toggleKept,
  viewOfCardSetRow,
  viewOfCardSetWire,
  type CardSetView,
  type ProposedTake,
} from "./cardSets";

const cards = [
  {
    kind: "concept",
    question: "Why is a JWT hard to revoke?",
    answer: "Nothing is looked up.",
    detail: ["Sessions live on the server."],
  },
  {
    kind: "concept",
    question: "What does a session store hold?",
    answer: "The session itself.",
    detail: [],
  },
  {
    kind: "foundation",
    question: "Where should a browser keep auth cookies?",
    answer: "httpOnly cookies.",
    detail: [],
  },
];

const view = (overrides: Partial<CardSetView>): CardSetView => ({
  id: "cs1",
  title: "JWT vs session tokens",
  cheatSheet: "## The difference",
  cards,
  takes: [],
  status: "proposed",
  savedSourceId: null,
  kept: null,
  keptTakes: null,
  ...overrides,
});

const suggested: ProposedTake = {
  title: "Student loans pushed up tuition",
  reasons: ["Lenders carry no risk."],
  counterpoint: "State funding fell too.",
  flag: "Evidence is mixed",
  ticked: false,
  adds_to: null,
};
const askedFor: ProposedTake = {
  ...suggested,
  title: "Rules lock young people out",
  flag: "",
  ticked: true,
  adds_to: { id: "k1", title: "The ladder is broken" },
};
const picks = (cardTicks: boolean[], takeTicks: boolean[] = []) => ({
  cards: cardTicks,
  takes: takeTicks,
  asNew: takeTicks.map(() => false),
});

describe("keeping cards and takes, and the Save count", () => {
  it("unticking a card drops it from what Save sends, and ticking it again brings it back", () => {
    const unticked = toggleKept(allKept(cards.length), 1);
    expect(keptIndices(unticked)).toEqual([0, 2]);
    expect(keptIndices(toggleKept(unticked, 1))).toEqual([0, 1, 2]);
  });

  it("names what Save keeps, leaving out a part with nothing ticked", () => {
    expect(saveLabel(picks([true, true, true], [false, true]), false)).toBe(
      "Save 3 cards, 1 take",
    );
    expect(saveLabel(picks([true, false], [false]), false)).toBe("Save 1 card");
    expect(saveLabel(picks([false], [true, true]), true)).toBe(
      "Update 2 takes",
    );
    expect(saveLabel(picks([false], [false]), false)).toBe("Save");
  });

  it("toasts what was saved", () => {
    expect(savedToast(picks([true, true, true], [true, true]))).toBe(
      "3 cards and 2 takes saved",
    );
    expect(savedToast(picks([true], [false]))).toBe("1 card saved");
  });
});

describe("the ticks the next question carries", () => {
  it("starts a set the owner never touched, or whose cards changed, with every card kept", () => {
    expect(ticksOf({}, view({}))).toEqual([true, true, true]);
    expect(ticksOf({ cs1: [false, true] }, view({}))).toEqual([
      true,
      true,
      true,
    ]);
    expect(
      ticksOf(
        { cs1: [true, false, true], other: [false, false, false] },
        view({}),
      ),
    ).toEqual([true, false, true]);
  });

  it("carries the kept indices only when a tick differs from how the set was proposed", () => {
    expect(cardSetChoice(view({}), picks([true, false, true]))).toEqual({
      proposal_id: "cs1",
      kept: [0, 2],
      card_count: 3,
    });
    expect(cardSetChoice(view({}), picks([true, true, true]))).toBeNull();
    expect(cardSetChoice(null, null)).toBeNull();

    const set = view({ takes: [suggested, askedFor] });
    const every = [true, true, true];
    expect(cardSetChoice(set, picks(every, [false, true]))).toBeNull();
    expect(cardSetChoice(set, picks(every, [true, true]))).toEqual({
      proposal_id: "cs1",
      kept: [0, 1, 2],
      card_count: 3,
      kept_takes: [0, 1],
      take_count: 2,
    });
  });

  it("reads stored take ticks back for the Kept line", () => {
    const choice = {
      proposal_id: "cs1",
      kept: [0, 2],
      card_count: 3,
      kept_takes: [1],
      take_count: 2,
    };
    const stored = storedChoice(JSON.stringify([{ card_set_choice: choice }]));
    expect(stored).toEqual(choice);
    expect(choiceLine(choice)).toBe("Kept 2 of 3 cards · 1 of 2 takes");
    expect(
      choiceLine({ kept: [], card_count: 0, kept_takes: [0], take_count: 1 }),
    ).toBe("Kept 1 of 1 take");
  });

  it("reads a question's stored ticks back for its Kept line, and nothing from an answer or a plain question", () => {
    const stored = JSON.stringify([
      {
        card_set_choice: { proposal_id: "cs1", kept: [0, 2, 4], card_count: 5 },
      },
    ]);
    const choice = storedChoice(stored);
    expect(choice).toEqual({
      proposal_id: "cs1",
      kept: [0, 2, 4],
      card_count: 5,
    });
    expect(choice && choiceLine(choice)).toBe("Kept 3 of 5 cards");
    expect(choiceLine({ kept: [], card_count: 1 })).toBe("Kept 0 of 1 card");

    expect(storedChoice(null)).toBeNull();
    expect(
      storedChoice(
        JSON.stringify([
          { label: "library", text: "A JWT is signed.", citations: [] },
        ]),
      ),
    ).toBeNull();
    expect(
      storedChoice(
        JSON.stringify([
          {
            card_set_choice: { proposal_id: "cs1", kept: ["0"], card_count: 5 },
          },
        ]),
      ),
    ).toBeNull();
    expect(storedChoice("not json")).toBeNull();
  });
});

describe("cardSetBlock", () => {
  it("shows a proposed set in full", () => {
    expect(cardSetBlock(view({}))).toEqual({ kind: "proposed" });
  });

  it("collapses a replaced set to one line", () => {
    expect(cardSetBlock(view({ status: "replaced" }))).toEqual({
      kind: "collapsed",
      left: "Earlier proposal",
      right: "Replaced",
    });
  });

  it("collapses a still-proposed stored set once the live answer holds a newer one", () => {
    expect(shownCardSetStatus(view({}), true)).toBe("replaced");
    expect(cardSetBlock(view({}), true)).toEqual({
      kind: "collapsed",
      left: "Earlier proposal",
      right: "Replaced",
    });
  });

  it("keeps a saved or discarded set as it ended, whatever the live answer holds", () => {
    expect(shownCardSetStatus(view({ status: "saved" }), true)).toBe("saved");
    expect(cardSetBlock(view({ status: "discarded" }), true)).toEqual({
      kind: "collapsed",
      left: "Cheat sheet · JWT vs session tokens",
      right: "Discarded",
    });
  });

  it("names a discarded note's set by its cards, since it has no cheat sheet", () => {
    expect(
      cardSetBlock(
        view({ status: "discarded", cheatSheet: "", title: "Liquid Staking" }),
      ),
    ).toEqual({
      kind: "collapsed",
      left: "Cards · Liquid Staking",
      right: "Discarded",
    });
  });

  it("says what a saved set kept, and links its item", () => {
    expect(
      cardSetBlock(
        view({ status: "saved", kept: [0, 2], savedSourceId: "s9" }),
      ),
    ).toEqual({
      kind: "saved",
      line: "✓ Saved · 2 cards",
      itemId: "s9",
    });
    expect(
      cardSetBlock(view({ status: "saved", kept: [1], keptTakes: [0, 1] })),
    ).toMatchObject({
      line: "✓ Saved · 1 card, 2 takes",
    });
  });
});

describe("a note's set", () => {
  it("has no cheat sheet when it is empty or blank, so the block hides the line", () => {
    expect(hasCheatSheet(view({ cheatSheet: "" }))).toBe(false);
    expect(hasCheatSheet(view({ cheatSheet: "  \n" }))).toBe(false);
    expect(hasCheatSheet(view({}))).toBe(true);
  });
});

describe("stored rows", () => {
  const pulled = {
    id: "cs1",
    conversation_id: "k1",
    message_id: "m1",
    title: "JWT vs session tokens",
    cheat_sheet: "## The difference",
    cards,
    status: "saved",
    saved_source_id: "s9",
    kept: [0, 2],
    takes: [suggested, askedFor],
    kept_takes: [1],
    created_at: "2026-11-09T10:00:00Z",
    updated_at: "2026-11-09T10:05:00Z",
    change_seq: 7,
  };

  it("reads back what it stored", () => {
    expect(
      viewOfCardSetRow({ id: pulled.id, ...cardSetValues(pulled) }),
    ).toEqual({
      id: "cs1",
      title: "JWT vs session tokens",
      cheatSheet: "## The difference",
      cards,
      status: "saved",
      savedSourceId: "s9",
      kept: [0, 2],
      takes: [suggested, askedFor],
      keptTakes: [1],
    });
  });

  it("reads a set from a server that knows no takes as having none", () => {
    const { takes: _takes, kept_takes: _kept, ...older } = pulled;
    const row = { id: older.id, ...cardSetValues(older) };
    expect(viewOfCardSetRow(row)).toMatchObject({ takes: [], keptTakes: null });
    expect(viewOfCardSetWire(older)).toMatchObject({
      takes: [],
      keptTakes: null,
    });
  });

  it("reads a card with no detail (an older server's) as having no lines", () => {
    const legacy = [
      { kind: "concept", question: "Q?", answer: "A." },
      { kind: "concept", question: "R?", answer: "B.", detail: ["x", 3] },
    ];
    const expected = [
      { kind: "concept", question: "Q?", answer: "A.", detail: [] },
      { kind: "concept", question: "R?", answer: "B.", detail: ["x"] },
    ];
    const row = {
      id: pulled.id,
      ...cardSetValues({ ...pulled, cards: legacy as never }),
    };
    expect(viewOfCardSetRow(row)?.cards).toEqual(expected);
    expect(
      viewOfCardSetWire({ ...pulled, cards: legacy as never }).cards,
    ).toEqual(expected);
  });

  it("stores a set that isn't saved yet with no kept list", () => {
    expect(
      cardSetValues({
        ...pulled,
        status: "proposed",
        saved_source_id: null,
        kept: null,
      }).kept,
    ).toBeNull();
  });

  it("skips a row whose status this phone doesn't know", () => {
    expect(
      viewOfCardSetRow({
        id: pulled.id,
        ...cardSetValues({ ...pulled, status: "archived" }),
      }),
    ).toBeNull();
  });
});

describe("opensByGoingBack", () => {
  it("goes back only when the chat was opened from that item's page", () => {
    expect(opensByGoingBack("n1", "n1")).toBe(true);
    expect(opensByGoingBack("n1", "n2")).toBe(false);
    expect(opensByGoingBack(undefined, "n1")).toBe(false);
  });
});

describe("startingPicks", () => {
  const asked = (choice: {
    proposal_id: string;
    kept: number[];
    card_count?: number;
    kept_takes?: number[];
    take_count?: number;
  }) => ({
    role: "user",
    segments: JSON.stringify([
      { card_set_choice: { card_count: 3, ...choice } },
    ]),
  });
  const answered = { role: "assistant", segments: null };

  it("starts every card kept and only the takes the owner asked for", () => {
    const set = view({ takes: [suggested, askedFor] });
    expect(picksOf({}, [], set)).toEqual({
      cards: [true, true, true],
      takes: [false, true],
      asNew: [false, false],
    });
  });

  it("takes the latest question's choice for this set", () => {
    const set = view({ takes: [suggested, askedFor] });
    const messages = [
      asked({ proposal_id: "cs1", kept: [0] }),
      answered,
      asked({
        proposal_id: "cs1",
        kept: [0, 2],
        kept_takes: [0],
        take_count: 2,
      }),
    ];
    expect(startingPicks(messages, set, "cards")).toEqual([true, false, true]);
    expect(startingPicks(messages, set, "takes")).toEqual([true, false]);
  });

  it("ignores a choice for another set, or for other counts of cards or takes", () => {
    const every = [true, true, true];
    const choices = [
      asked({ proposal_id: "other", kept: [0] }),
      asked({ proposal_id: "cs1", kept: [0], card_count: 2 }),
      asked({ proposal_id: "cs1", kept: [0], kept_takes: [], take_count: 1 }),
    ];
    for (const choice of choices)
      expect(startingPicks([choice], view({}), "cards")).toEqual(every);
  });

  it("forgets older unticks once a later question went with every card ticked", () => {
    const messages = [
      asked({ proposal_id: "cs1", kept: [0, 2] }),
      answered,
      { role: "user", segments: null },
    ];
    expect(startingPicks(messages, view({}), "cards")).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("keeps the ticks of a set's cards and takes apart", () => {
    const set = view({ takes: [suggested, askedFor] });
    const ticks = { [pickRows(set, "takes").id]: [true, true] };
    expect(picksOf(ticks, [], set)).toEqual({
      cards: [true, true, true],
      takes: [true, true],
      asNew: [false, false],
    });
  });
});
