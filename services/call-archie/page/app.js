const $ = (id) => document.getElementById(id);
const CLOSE_REASONS = {
  4000: "Call Archie is switched off",
  4001: "Sign in again to call",
  4002: "Another call is already on",
};
let call = null;

async function showSignedIn() {
  const signedIn = (await fetch("/me")).ok;
  $("login").hidden = signedIn;
  $("call").hidden = !signedIn;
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

function add(className, text) {
  const item = document.createElement("li");
  item.className = className;
  item.textContent = text;
  $("transcript").append(item);
  item.scrollIntoView({ block: "nearest" });
  return item;
}

async function start() {
  $("status").textContent = "Connecting…";
  $("transcript").replaceChildren();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch {
    $("status").textContent = "Allow the microphone to call";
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
  const { kind, data } = message;
  if (kind === "call_started") $("status").textContent = "Listening";
  if (kind === "bot_started") $("status").textContent = "Archie is talking";
  if (kind === "bot_stopped") $("status").textContent = "Listening";
  if (kind === "interim") $("heard").textContent = data.text;
  if (kind === "user_said") {
    add("user", data.text);
    $("heard").textContent = "";
  }
  if (kind === "archie_said") add("archie", data.text);
  if (kind === "never_spoken") {
    const struck = document.createElement("s");
    struck.textContent = ` ${data.text}`;
    [...$("transcript").querySelectorAll("li.archie")].at(-1)?.append(struck);
  }
  if (kind === "ignored") add("note", data.text ? `Ignored “${data.text}”` : "Ignored a sound with no words");
  if (kind === "turn_mark" && data.mark !== "complete" && data.mark) add("note", "Waiting, you sounded mid-thought");
  if (kind === "latency") add("note", `Reply took ${data.total_secs.toFixed(1)} s`);
  if (kind === "error") add("note", `Something went wrong: ${data.message}`);
}

function hangUp(reason) {
  if (!call) return;
  const { socket, audio, stream } = call;
  call = null;
  socket.onclose = null;
  socket.close();
  stream.getTracks().forEach((track) => track.stop());
  audio.close();
  $("toggle").textContent = "Start call";
  $("status").textContent = reason;
  $("heard").textContent = "";
}

showSignedIn();
