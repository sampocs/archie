"""End-to-end scripted calls: synthetic speech in, events out, against a running Call Archie.

    CALL_ARCHIE_PASSCODE=... uv run python scripts/scripted_call.py https://the-service.up.railway.app

It uses the real speech, LLM and voice services, so it costs a few cents. Needs an ffmpeg built with flite.
"""

import asyncio
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.parse
from pathlib import Path
from typing import Any

import httpx
import websockets

RATE = 16_000
CHUNK = 640  # 20 ms of 16-bit mono
SILENCE = b"\x00" * CHUNK


def speech(text: str) -> bytes:
    """`text` spoken by flite, as 16 kHz 16-bit mono."""
    with tempfile.TemporaryDirectory() as folder:
        source = Path(folder) / "text.txt"
        source.write_text(text)
        command = ["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", f"flite=textfile={source}:voice=slt"]
        command += ["-ar", str(RATE), "-ac", "1", "-f", "s16le", "-"]
        return subprocess.run(command, check=True, capture_output=True).stdout


class Call:
    """One call, streaming the microphone in real time the whole way through."""

    def __init__(self, socket: websockets.ClientConnection) -> None:
        """Start reading events and sending silence."""
        self.events: list[dict[str, Any]] = []
        self._socket = socket
        self._queue = bytearray()
        self._arrived = asyncio.Event()
        self._started = time.monotonic()
        self._tasks = [asyncio.create_task(self._read()), asyncio.create_task(self._send())]

    def now(self) -> float:
        """Seconds since the socket opened."""
        return time.monotonic() - self._started

    async def say(self, text: str) -> float:
        """Speak `text`, returning when it started once it has all been sent."""
        began = self.now()
        self._queue.extend(speech(text))
        while self._queue:
            await asyncio.sleep(0.02)
        return began

    async def wait(self, kind: str, *, after: float = 0.0, timeout: float = 15.0) -> dict[str, Any] | None:
        """The first `kind` event received after `after`, or None if none arrives in time."""
        deadline = self.now() + timeout
        while True:
            found = self.find(kind, after=after)
            if found:
                return found[0]
            if self.now() > deadline:
                return None
            self._arrived.clear()
            try:
                await asyncio.wait_for(self._arrived.wait(), 0.2)
            except TimeoutError:
                pass

    def find(self, kind: str, *, after: float = 0.0) -> list[dict[str, Any]]:
        """Every `kind` event received after `after`."""
        return [event for event in self.events if event["kind"] == kind and event["at"] > after]

    async def close(self) -> None:
        """Stop both tasks."""
        for task in self._tasks:
            task.cancel()

    async def _read(self) -> None:
        async for message in self._socket:
            if isinstance(message, bytes):
                continue
            event = json.loads(message)
            if event["type"] != "event":
                continue
            self.events.append({**event, "at": self.now()})
            self._arrived.set()

    async def _send(self) -> None:
        due = time.monotonic()
        while True:
            chunk = bytes(self._queue[:CHUNK]).ljust(CHUNK, b"\x00") if self._queue else SILENCE
            del self._queue[:CHUNK]
            await self._socket.send(chunk)
            due += 0.02
            await asyncio.sleep(max(0.0, due - time.monotonic()))


def check(passed: bool, what: str) -> None:
    """Fail the scenario unless `passed`."""
    if not passed:
        raise AssertionError(what)


async def a_question(call: Call) -> str:
    """A plain question gets an answer."""
    began = await call.say("What is the tallest mountain in the world?")
    check(bool(await call.wait("user_said", after=began)), "the question was never taken as a turn")
    reply = await call.wait("archie_said", after=began, timeout=30)
    check(bool(reply), "no answer")
    latency = call.find("latency", after=began)
    took = f"{latency[0]['data']['total_secs']:.2f}s" if latency else "unknown"
    return f"reply took {took}: {reply['data']['text']}"


async def a_pause_mid_question(call: Call) -> str:
    """Archie waits through a pause instead of answering half a question."""
    began = await call.say("Can you tell me why the sky is")
    await asyncio.sleep(1.2)
    check(not call.find("bot_started", after=began), "Archie talked over the pause")
    await call.say("blue during the day?")
    check(bool(await call.wait("archie_said", after=began, timeout=30)), "no answer after finishing")
    return f"turn marks: {[event['data']['mark'] for event in call.find('turn_mark', after=began)]}"


async def a_listening_noise(call: Call) -> str:
    """'mm hmm' and 'I see' while Archie talks don't stop it."""
    began = await call.say("Tell me a long story about a lighthouse keeper, at least eight sentences.")
    check(bool(await call.wait("bot_started", after=began, timeout=30)), "no story")
    await asyncio.sleep(2)
    noise = await call.say("mm hmm.")
    await asyncio.sleep(2)
    await call.say("I see.")
    await asyncio.sleep(2)
    check(not call.find("interruption", after=noise), "Archie stopped for a listening noise")
    return f"ignored: {[event['data']['text'] for event in call.find('ignored', after=noise)]}"


async def an_interruption(call: Call) -> str:
    """A real word stops Archie quickly, and only what played is kept."""
    began = await call.say("Tell me a long story about a lighthouse keeper, at least eight sentences.")
    check(bool(await call.wait("bot_started", after=began, timeout=30)), "no story")
    await asyncio.sleep(3)
    cut = call.now()
    speaking = asyncio.create_task(call.say("Wait, stop."))
    stopped = await call.wait("interruption", after=cut, timeout=5)
    await speaking
    check(bool(stopped), "Archie kept talking")
    check(bool(await call.wait("never_spoken", after=cut, timeout=5)), "no record of the unplayed text")
    return f"stopped {stopped['at'] - cut:.2f}s after speaking began"


async def a_dropped_lookup(call: Call) -> str:
    """Moving on while Archie looks something up drops the lookup, and the call says so."""
    began = await call.say("Search the web for where the 1940 N F L championship game was played.")
    used = await call.wait("tool_call", after=began, timeout=20)
    check(bool(used), "nothing was looked up")
    await call.say("Never mind, forget it.")
    dropped = await call.wait("tool_dropped", after=used["at"], timeout=5)
    check(bool(dropped), "the lookup finished first, or was never reported as dropped")
    return f"dropped {dropped['data']['name']} after {dropped['data']['secs']}s"


async def an_unfinished_thought(call: Call) -> str:
    """A sentence left hanging gets silence, then a nudge."""
    began = await call.say("What I was really wondering about is the")
    reply = await call.wait("archie_said", after=began, timeout=20)
    check(bool(reply), "Archie never said it was listening")
    check("listening" in reply["data"]["text"].lower(), f"answered a half sentence: {reply['data']['text']}")
    return f"nudged after {reply['at'] - began:.1f}s"


async def _asked(call: Call, text: str, *, tool: str) -> str:
    """Say `text` during the news and expect `tool`, then an answer."""
    check(bool(await call.wait("story", timeout=30)), "no story: is there an open brief?")
    await asyncio.sleep(3)
    began = await call.say(text)
    used = await call.wait("tool_call", after=began, timeout=20)
    names = [event["data"]["name"] for event in call.find("tool_call", after=began)]
    check(bool(used) and tool in names, f"expected {tool}, got {names}")
    reply = await call.wait("archie_said", after=used["at"], timeout=30)
    check(bool(reply), "no answer")
    return f"{names}: {reply['data']['text']}"


async def the_radio_moves_on(call: Call) -> str:
    """With nobody talking, one story follows another."""
    check(bool(await call.wait("story", timeout=30)), "no story: is there an open brief?")
    first = call.find("story")[0]
    second = await call.wait("story", after=first["at"], timeout=60)
    check(bool(second), "no second story")
    return f"{first['data']['headline']} / {second['data']['headline']}"


async def next_story(call: Call) -> str:
    """'Next' moves on."""
    return await _asked(call, "Next story please.", tool="next_story")


async def a_jump(call: Call) -> str:
    """A story can be asked for by number."""
    return await _asked(call, "Skip ahead to story number three.", tool="go_to_story")


async def the_newsletters(call: Call) -> str:
    """A follow-up reads the newsletters behind the story."""
    return await _asked(call, "What else did the newsletter say about that?", tool="read_story_sources")


async def a_library_question(call: Call) -> str:
    """A question about saved things searches the library."""
    return await _asked(call, "What have I saved about interest rates?", tool="search_library")


async def a_web_question(call: Call) -> str:
    """A fact outside the news and library goes to the web."""
    text = "Search the web for where the 1940 N F L championship game was played."
    return await _asked(call, text, tool="search_web")


async def quiet(call: Call) -> str:
    """'Stop' holds the stories."""
    detail = await _asked(call, "Stop the news for now.", tool="pause_news")
    stopped = await call.wait("bot_stopped", after=call.find("tool_call")[-1]["at"], timeout=20)
    check(bool(stopped), "Archie never finished answering")
    await asyncio.sleep(8)
    check(not call.find("story", after=stopped["at"]), "a story started while paused")
    return detail


SCENARIOS = [
    a_question,
    a_pause_mid_question,
    a_listening_noise,
    an_interruption,
    a_dropped_lookup,
    an_unfinished_thought,
    the_radio_moves_on,
    next_story,
    a_jump,
    the_newsletters,
    a_library_question,
    a_web_question,
    quiet,
]


async def main(base: str, names: list[str]) -> int:
    """Run the chosen scenarios, each on its own call, and return how many failed."""
    async with httpx.AsyncClient(base_url=base) as client:
        response = await client.post("/login", json={"passcode": os.environ["CALL_ARCHIE_PASSCODE"]})
        response.raise_for_status()
        cookie = "; ".join(f"{name}={value}" for name, value in response.cookies.items())

    host = urllib.parse.urlsplit(base)
    address = f"{'wss' if host.scheme == 'https' else 'ws'}://{host.netloc}/ws"
    failed = 0
    for scenario in SCENARIOS:
        if names and scenario.__name__ not in names:
            continue
        async with websockets.connect(address, origin=base, additional_headers={"Cookie": cookie}) as socket:
            call = Call(socket)
            try:
                check(bool(await call.wait("bot_stopped", timeout=30)), "no greeting")
                await asyncio.sleep(0.5)
                print(f"PASS {scenario.__name__}: {await scenario(call)}")
            except AssertionError as error:
                failed += 1
                print(f"FAIL {scenario.__name__}: {error}")
                for event in call.events:
                    if event["kind"] != "vad_score":
                        print(f"     {event['at']:6.2f} {event['kind']} {event['data']}")
            finally:
                await call.close()
        await asyncio.sleep(1)
    return failed


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1].rstrip("/"), sys.argv[2:])))
