// The call itself: sign in, microphone, speaker, events coming in, and replaying a turn.
const CLOSE_REASONS = {
  4000: "Call Archie is switched off",
  4001: "Sign in again to call",
  4002: "Another call is already on",
};
let call = null; // the connection, while on a call
let history = newCall(); // what happened on the latest call
let callId = null;
let dirty = false;

function redraw() {
  if (dirty) return;
  dirty = true;
  requestAnimationFrame(() => {
    dirty = false;
    draw(history);
  });
}

async function showSignedIn() {
  const signedIn = (await fetch("/me")).ok;
  $("login").hidden = signedIn;
  $("call").hidden = !signedIn;
  $("toggle").hidden = !signedIn;
  $("live").hidden = !signedIn;
  if (signedIn) redraw();
}

$("login").addEventListener("submit", async (event) => {
  event.preventDefault();
  const response = await fetch("/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: $("passcode").value }),
  });
  $("login-error").textContent = response.ok ? "" : "Wrong passcode";
  await showSignedIn();
});

$("toggle").addEventListener("click", async () => {
  if (call) return hangUp("Call ended");
  // Starting takes a while (the microphone prompt), and a second click must not start a second call.
  $("toggle").disabled = true;
  try {
    await start();
  } finally {
    $("toggle").disabled = false;
  }
});

function pick(item) {
  stopReplay();
  view.picked = item;
  redraw();
}

$("follow").addEventListener("click", () => pick(null));

$("play").addEventListener("click", async () => {
  if (view.playing) {
    stopReplay();
    return redraw();
  }
  const [from, to] = turnRange(history, view.picked);
  const { offset } = history.recorded;
  const start = Math.max(0, from - offset);
  // Made inside the click, or iPhone Safari won't let it play.
  const audio = new AudioContext();
  view.playing = audio;
  redraw();
  try {
    const response = await fetch(`/calls/${callId}/audio?start=${start.toFixed(2)}&end=${(to - offset).toFixed(2)}`);
    if (!response.ok) throw new Error(`${response.status}`);
    const clip = await audio.decodeAudioData(await response.arrayBuffer());
    if (view.playing !== audio) return;
    const source = audio.createBufferSource();
    source.buffer = clip;
    source.connect(audio.destination);
    source.onended = () => {
      if (view.playing !== audio) return;
      stopReplay();
      redraw();
    };
    source.start();
    const began = audio.currentTime;
    const follow = () => {
      if (view.playing !== audio) return;
      draw(history, start + offset + audio.currentTime - began);
      requestAnimationFrame(follow);
    };
    follow();
  } catch {
    if (view.playing !== audio) return;
    stopReplay();
    redraw();
    $("notice").textContent = "Couldn’t play that turn";
  }
});

function stopReplay() {
  view.playing?.close();
  view.playing = null;
}

async function start() {
  stopReplay();
  $("notice").textContent = "Connecting…";
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch {
    $("notice").textContent = "Allow the microphone to call";
    return;
  }

  const audio = new AudioContext();
  await audio.audioWorklet.addModule("/page/mic.js");
  const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  socket.binaryType = "arraybuffer";
  call = { socket, audio, stream, playing: new Set(), playAt: 0 };

  const mic = new AudioWorkletNode(audio, "mic");
  mic.port.onmessage = ({ data }) => socket.readyState === WebSocket.OPEN && socket.send(data);
  audio.createMediaStreamSource(stream).connect(mic);

  $("toggle").textContent = "Hang up";
  socket.onmessage = ({ data }) => (typeof data === "string" ? onMessage(JSON.parse(data)) : play(data));
  socket.onclose = ({ code }) => hangUp(CLOSE_REASONS[code] || "Call ended");
}

function play(buffer) {
  const samples = new Int16Array(buffer);
  const chunk = call.audio.createBuffer(1, samples.length, 24000);
  chunk.getChannelData(0).set(Float32Array.from(samples, (sample) => sample / 32768));
  const source = call.audio.createBufferSource();
  source.buffer = chunk;
  source.connect(call.audio.destination);
  // A small cushion so uneven delivery doesn't crackle.
  call.playAt = Math.max(call.playAt, call.audio.currentTime + 0.05);
  source.start(call.playAt);
  call.playAt += chunk.duration;
  call.playing.add(source);
  source.onended = () => call && call.playing.delete(source);
}

function onMessage(message) {
  if (message.type === "clear") {
    for (const source of call.playing) source.stop();
    call.playing.clear();
    call.playAt = 0;
    return;
  }
  // Only the call's own events have a time to draw them at.
  if (message.type !== "event") return;
  if (message.kind === "call_started") {
    // The last call stays on screen until the next one actually connects.
    history = newCall();
    view.picked = null;
    callId = message.data.call_id;
    $("notice").textContent = "";
  }
  if (message.kind === "error") $("notice").textContent = `Something went wrong: ${message.data.message}`;
  fold(history, message);
  redraw();
}

function hangUp(reason) {
  if (!call) return;
  const { socket, audio, stream } = call;
  call = null;
  socket.onclose = null;
  socket.close();
  stream.getTracks().forEach((track) => track.stop());
  audio.close();
  history.ended = true;
  $("toggle").textContent = "Start call";
  $("notice").textContent = reason === "Call ended" ? "" : reason;
  redraw();
}

showSignedIn();
