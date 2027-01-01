// Draws the folded call. `view` holds what the person picked.
const $ = (id) => document.getElementById(id);
const WINDOW_SECS = 10;
const view = { picked: null, playing: null };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// A space that doesn't break, so a time never wraps away from its unit.
const secs = (value) => `${value.toFixed(2)}\u00a0s`;

// The stretch of the call that is this turn: what you said, through the end of Archie's reply or what was dropped.
function turnRange(call, item) {
  const end = Math.max(item.end, item.until ?? 0, item.reply ? item.reply.end ?? call.now : 0);
  return [Math.max(0, item.start - 0.5), end + 0.5];
}

function facts(item) {
  const parts = [];
  if (item.pauses) parts.push(`${item.pauses} ${item.pauses > 1 ? "pauses" : "pause"} waited out`);
  parts.push(...item.tags);
  if (item.latency) parts.push(`reply ${secs(item.latency.total_secs)}`);
  return parts.join(", ");
}

function drawConversation(call) {
  const box = $("talk");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  let changed = false;
  while (box.children.length > call.items.length) box.lastChild.remove();
  call.items.forEach((item, index) => {
    const key = [item.who, item.text, item.lost, item.done, item.who === "you" && facts(item), view.picked === item];
    const signature = JSON.stringify(key);
    let node = box.children[index];
    if (node?.dataset.key === signature) return;
    const fresh = el(item.who === "you" ? "button" : "div", `entry ${item.who}`);
    fresh.dataset.key = signature;
    if (item.who === "you") {
      fresh.type = "button";
      fresh.setAttribute("aria-pressed", view.picked === item);
      fresh.onclick = () => pick(item);
      fresh.append(el("span", item.done ? "said" : "said partial", item.text || "…"), el("small", "", facts(item)));
    } else if (item.who === "ignored") {
      fresh.append(el("small", "", item.text ? `Ignored “${item.text}”` : "Ignored a sound with no words"));
    } else {
      const said = el("span", "", item.text);
      if (item.lost) said.append(" ", el("del", "", item.lost));
      fresh.append(said);
    }
    node ? node.replaceWith(fresh) : box.append(fresh);
    changed = true;
  });
  if (changed && atBottom) box.scrollTop = box.scrollHeight;
}

function scoreLine(call, from, to) {
  const points = [];
  // The window is usually the latest few seconds, so look from the end.
  for (let i = call.scores.length - 1; i >= 0; i -= 1) {
    const [t, score] = call.scores[i];
    if (t > to) continue;
    if (t < from) break;
    points.push(`${(((t - from) / (to - from)) * 100).toFixed(2)} ${(30 - score * 27).toFixed(1)}`);
  }
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 100 32");
  svg.setAttribute("preserveAspectRatio", "none");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  if (points.length) path.setAttribute("d", `M${points.join("L")}`);
  svg.append(path);
  return svg;
}

function lane(name, children, head) {
  const row = el("div", "row");
  const track = el("div", "track");
  track.append(...children);
  if (head !== null) {
    const line = el("span", "head");
    line.style.left = `${head}%`;
    track.append(line);
  }
  row.append(el("span", "", name), track);
  return row;
}

function drawTimeline(call, from, to, head) {
  const left = (t) => ((t - from) / (to - from)) * 100;
  const marker = head !== null && head >= from && head <= to ? left(head) : null;
  const rows = [lane("Voice score", [scoreLine(call, from, to)], marker)];
  for (const name of LANES) {
    const marks = [];
    for (const bar of call.bars) {
      if (bar.lane !== name) continue;
      const end = bar.end ?? Math.min(call.now, bar.until ?? call.now);
      const start = Math.max(bar.start, from);
      const stop = Math.min(end, to);
      if (stop <= start) continue;
      // A long reply shows its latest words once its start has scrolled off.
      const label = bar.kind === "archie" && bar.start < from ? `…${bar.label.slice(-46)}` : bar.label;
      const node = el("span", `bar ${bar.kind}`, label);
      node.style.left = `${left(start)}%`;
      node.style.width = `${left(stop) - left(start)}%`;
      node.title = bar.label;
      marks.push(node);
    }
    for (const chip of call.chips) {
      if (chip.lane !== name || chip.t < from || chip.t > to) continue;
      const node = el("span", `chip ${chip.kind}`, chip.label);
      node.style.left = `${left(chip.t)}%`;
      marks.push(node);
    }
    rows.push(lane(name, marks, marker));
  }
  const ticks = [];
  const step = to - from > 16 ? Math.ceil((to - from) / 8) : to - from > 8 ? 2 : 1;
  for (let t = Math.ceil(from / step) * step; t < to - 0.3; t += step) {
    if (left(t) < 2) continue;
    const tick = el("span", "tick", String(t));
    tick.style.left = `${left(t)}%`;
    ticks.push(tick);
  }
  rows.push(lane("Call seconds", ticks, null));
  $("timeline").replaceChildren(...rows);
  spreadChips();
}

// Chips mark moments, so two can land on top of each other or hang off the edge. Each is nudged clear.
function spreadChips() {
  for (const track of $("timeline").querySelectorAll(".track")) {
    const chips = [...track.querySelectorAll(".chip")].sort((a, b) => a.offsetLeft - b.offsetLeft);
    let free = track.clientWidth;
    // From the right, so the newest stays inside the card and earlier ones make room for it.
    for (const chip of chips.reverse()) {
      const left = Math.min(chip.offsetLeft, free - chip.offsetWidth);
      chip.style.left = `${left}px`;
      free = left - 2;
    }
  }
}

// Pipecat names a stage's owner after its service class or the setting behind it.
function ownerName(owner) {
  if (owner.includes("Websocket")) return "WebSocket";
  return owner.replace(/^config: /, "").replace(/(STT|LLM|TTS)Service#\d+$/, "").replace(/#\d+$/, "");
}

function drawStages(reply, picked) {
  $("stages-title").textContent = reply
    ? `${picked ? "Time to reply" : "Last time to reply"}: ${secs(reply.total_secs)}`
    : "Time to reply";
  if (!reply) {
    $("stages").replaceChildren(el("small", "", "Filled in when Archie starts replying."));
    return;
  }
  const longest = Math.max(...reply.contributions.map((part) => part.duration_secs));
  const rows = reply.contributions.map((part) => {
    const row = el("div", part.duration_secs === longest ? "stage top" : "stage");
    const meter = el("i");
    meter.style.width = `${Math.max(1, (part.duration_secs / longest) * 100)}%`;
    // Pipecat calls the time no stage accounts for "pipeline"; most of it is waiting to see if you have finished.
    const [label, owner] = part.key === "pipeline" ? ["waiting and other", ""] : [part.label, ownerName(part.owner)];
    row.append(el("span", "", label), el("small", "", owner), meter);
    row.append(el("b", "", secs(part.duration_secs)));
    return row;
  });
  $("stages").replaceChildren(...rows);
}

function describe({ kind, data }) {
  const fields = Object.entries(data)
    .filter(([key]) => key !== "contributions" && key !== "call_id")
    .map(([key, value]) => `${key}=${typeof value === "string" ? `“${value}”` : value}`);
  return `${kind} ${fields.join(" ")}`;
}

function logRow(entry) {
  const row = el("div", entry.kind === "error" ? "error" : "");
  row.append(el("time", "", entry.t.toFixed(2)), el("span", "", describe(entry)));
  return row;
}

// Only the new rows are added: rebuilding thousands of them late in a call would stall the audio.
function drawLog(entries) {
  const box = $("log");
  const same = box.first === entries[0] && box.childElementCount <= entries.length;
  if (same && box.childElementCount === entries.length) return;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  if (!same) box.replaceChildren();
  box.first = entries[0];
  box.append(...entries.slice(box.childElementCount).map(logRow));
  if (atBottom || !same) box.scrollTop = box.scrollHeight;
}

function canPlay(call, item) {
  if (!item?.done || !call.recorded) return false;
  return call.ended || call.recorded.until >= turnRange(call, item)[1];
}

function draw(call, head = null) {
  const picked = view.picked;
  $("state").textContent = call.ended ? "Call ended" : call.state;
  $("score").textContent = (call.ended ? 0 : call.scores.at(-1)?.[1] ?? 0).toFixed(2);
  const latest = call.replies.at(-1);
  const total = call.replies.reduce((sum, reply) => sum + reply.total_secs, 0);
  $("last-reply").textContent = latest ? secs(latest.total_secs) : "None yet";
  $("average").textContent = latest ? secs(total / call.replies.length) : "None yet";
  $("clock").textContent = `${Math.floor(call.now / 60)}:${String(Math.floor(call.now % 60)).padStart(2, "0")}`;

  drawConversation(call);
  const width = matchMedia("(max-width: 560px)").matches ? 6 : WINDOW_SECS;
  const [from, to] = picked ? turnRange(call, picked) : [Math.max(0, call.now - width), Math.max(call.now, width)];
  drawTimeline(call, from, to, head);
  $("view-title").textContent = picked ? "Selected turn" : call.ended ? "End of the call" : "Live";
  $("follow").hidden = !picked;
  $("play").hidden = !picked;
  $("play").disabled = !canPlay(call, picked);
  $("play").textContent = view.playing ? "Stop" : "Play turn";
  drawStages(picked ? picked.latency : latest, Boolean(picked));
  drawLog(picked ? call.log.filter((entry) => entry.t >= from && entry.t <= to) : call.log);
}
