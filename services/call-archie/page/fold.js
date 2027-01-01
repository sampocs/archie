// Turns the call's events into what the page shows. It only knows what the events say.
const LANES = ["You", "Turn check", "LLM", "Tools", "News", "Archie"];

function newCall() {
  return {
    now: 0,
    state: "Listening",
    scores: [], // [t, score], about ten a second
    bars: [], // {lane, start, end, kind, label}; end is null while it is still going
    chips: [], // {lane, t, kind, label}
    items: [], // the conversation: what you said, what Archie said, and what was ignored
    log: [],
    replies: [], // latency breakdowns, one per turn Archie answered
    recorded: null, // {offset, until}: where the saved audio sits on the call's clock
    ended: false,
    open: {}, // the bar still going in each lane
    you: null, // your turn in progress
    answered: null, // your last finished turn, waiting for its reply
    archie: null,
    early: [], // words that arrived just ahead of "Archie started speaking"
  };
}

function openBar(call, lane, start, kind, label = "") {
  closeBar(call, lane, start);
  const bar = { lane, start, end: null, kind, label };
  call.bars.push(bar);
  call.open[lane] = bar;
  return bar;
}

function closeBar(call, lane, end) {
  const bar = call.open[lane];
  if (!bar) return;
  // A hold that was never cut short ends on its own.
  bar.end = bar.until ? Math.min(end, bar.until) : Math.max(bar.start, end);
  delete call.open[lane];
}

function yourTurn(call, t) {
  if (!call.you) {
    call.you = { who: "you", start: t, end: t, finals: "", text: "", pauses: 0, paused: false, tags: [], done: false };
    call.items.push(call.you);
  }
  return call.you;
}

// The words can arrive after you have gone quiet, when the bar is already closed.
function labelYou(call, text) {
  const bar = call.open.You ?? call.bars.findLast((each) => each.lane === "You");
  if (bar) bar.label = text;
}

// VAD needs a moment of sound, or of silence, before it says so.
const VAD_LAG = 0.2;

const HANDLERS = {
  vad_started(call, t) {
    const you = yourTurn(call, t - VAD_LAG);
    if (you.paused) you.pauses += 1;
    you.paused = false;
    openBar(call, "You", t - VAD_LAG, "you");
    closeBar(call, "Turn check", t);
    // The LLM bar stays: if this is only a noise, the reply being worked on still comes.
    call.state = "You’re speaking";
  },
  vad_stopped(call, t) {
    closeBar(call, "You", t - VAD_LAG);
    if (call.you) {
      call.you.paused = true;
      call.you.end = t - VAD_LAG;
    }
    if (call.open.Archie) call.state = "Archie is speaking";
    else call.state = call.open.LLM ? "Thinking" : "Checking if you’re done";
  },
  interim(call, t, { text }) {
    const you = yourTurn(call, t);
    you.text = `${you.finals} ${text}`.trim();
    labelYou(call, text);
  },
  transcript(call, t, { text }) {
    const you = yourTurn(call, t);
    you.finals = `${you.finals} ${text}`.trim();
    you.text = you.finals;
    labelYou(call, text);
  },
  ignored(call, t, { text }) {
    call.chips.push({ lane: "Turn check", t, kind: "no", label: "ignored" });
    const noise = { who: "ignored", start: t, end: t, text };
    const you = call.you;
    // An "okay" said on top of a turn in progress is taken back out of it.
    if (you && text && you.finals.endsWith(text)) {
      you.finals = you.finals.slice(0, -text.length).trim();
      you.text = you.finals;
    }
    // A noise that had started a turn of its own becomes the note about it.
    if (you && !you.text) {
      noise.start = you.start;
      call.items[call.items.lastIndexOf(you)] = noise;
      call.you = null;
    } else {
      call.items.push(noise);
    }
    if (call.open.Archie) call.state = "Archie is speaking";
  },
  turn_score(call, t, { score }) {
    const kind = score >= 0.8 ? "ok" : "no";
    call.chips.push({ lane: "Turn check", t, kind, label: `${Math.round(score * 100)}%` });
  },
  hold(call, t, { secs }) {
    const bar = openBar(call, "Turn check", t, "wait", "hold");
    bar.until = t + secs;
    call.state = "Waiting in case you go on";
  },
  llm_started(call, t) {
    closeBar(call, "Turn check", t);
    openBar(call, "LLM", t, "llm", "LLM");
    // The last reply is over, so nothing written from here on belongs to it.
    if (!call.open.Archie) call.archie = null;
    call.state = "Thinking";
  },
  turn_mark(call, t, { mark }) {
    closeBar(call, "LLM", t);
    if (!mark) return;
    const finished = mark === "complete";
    const label = { complete: "finished", short: "cut off", long: "thinking" }[mark] || mark;
    call.chips.push({ lane: "LLM", t, kind: finished ? "ok" : "no", label });
    if (!finished) call.state = "Waiting, you sounded mid-thought";
  },
  user_said(call, t, { text }) {
    const you = yourTurn(call, t);
    you.text = text;
    you.done = true;
    call.answered = you;
    call.you = null;
  },
  story(call, t, { number, total, by }) {
    const label = by === "radio" ? `story ${number} of ${total}` : `story ${number} asked`;
    call.chips.push({ lane: "News", t, kind: "ok", label });
  },
  story_heard(call, t) {
    call.chips.push({ lane: "News", t, kind: "ok", label: "heard" });
  },
  prepared(call, t) {
    call.chips.push({ lane: "News", t, kind: "ok", label: "prepared" });
  },
  tool_call(call, t, { name }) {
    openBar(call, "Tools", t, "tool", name);
    const by = call.you || call.answered;
    if (by && !by.tags.includes(name)) by.tags.push(name);
    call.state = "Looking it up";
  },
  tool_result(call, t, { ok, secs }) {
    const bar = call.open.Tools;
    if (!bar) return;
    // Most lookups take milliseconds, too short to see as a bar.
    call.chips.push({ lane: "Tools", t, kind: ok ? "ok" : "no", label: `${bar.label} ${ok ? "" : "failed "}${secs.toFixed(1)} s` });
    closeBar(call, "Tools", t);
  },
  latency(call, t, data) {
    call.replies.push(data);
    if (call.answered) call.answered.latency = data;
  },
  bot_started(call, t) {
    call.archie = { who: "archie", start: t, end: null, text: call.early.join(" "), lost: "" };
    call.early = [];
    call.items.push(call.archie);
    if (call.answered && !call.answered.reply) call.answered.reply = call.archie;
    openBar(call, "Archie", t, "archie", call.archie.text);
    call.state = "Archie is speaking";
  },
  word(call, t, { text }) {
    // The first word of a reply can be reported before the reply itself.
    if (!call.open.Archie) return call.early.push(text);
    call.archie.text = `${call.archie.text} ${text}`.trim();
    call.open.Archie.label = call.archie.text;
  },
  archie_said(call, t, { text }) {
    if (call.archie) call.archie.text = text;
  },
  never_spoken(call, t, { text }) {
    // A reply can be dropped before any of it plays.
    if (!call.archie) call.items.push({ who: "archie", start: t, end: t, text: "", lost: text });
    else call.archie.lost = text;
  },
  interruption(call, t) {
    // A lookup that is cut off never reports back.
    closeBar(call, "Tools", t);
    const by = call.you || call.answered;
    if (by && !by.tags.includes("interrupted Archie")) by.tags.push("interrupted Archie");
  },
  bot_stopped(call, t) {
    closeBar(call, "Archie", t);
    if (call.archie) call.archie.end = t;
    if (!call.open.You) call.state = "Listening";
  },
  recorded(call, t, { secs }) {
    call.recorded = { offset: t - secs, until: t };
  },
  error() {},
};

// Too frequent to read in a list.
const NOT_LOGGED = new Set(["vad_score", "word", "interim", "recorded"]);

function fold(call, { t, kind, data }) {
  call.now = Math.max(call.now, t);
  if (kind === "vad_score") call.scores.push([t, data.score]);
  if (!NOT_LOGGED.has(kind)) call.log.push({ t, kind, data });
  HANDLERS[kind]?.(call, t, data);
}
