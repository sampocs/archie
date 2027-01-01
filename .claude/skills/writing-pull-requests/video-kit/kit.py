"""Builds a pull request's review video from a talk: voice, captions, decision cards, code tour and closing question.

A script writes the talk first, then places each visual at the words it belongs to with `Talk.at`. See `example.py`.
"""

import dataclasses
import difflib
import html
import itertools
import json
import pathlib
import re
import shutil
import subprocess

import numpy as np
import pygments
import pygments.lexers
import pygments.util
import soundfile
from pygments.token import Token

RATE = 24000
WIDTH, HEIGHT = 1920, 1080
# Below this line sits the caption; pictures and code stay above it.
CAPTION_TOP = 828
_LINE = 52
_CODE_TOP = 190
_HERE = pathlib.Path(__file__).parent
_SENTENCE_END = re.compile(r"(?<=[.?!]) (?=[A-Z])")
_COLORS = {
    Token.Keyword: "#8b2fb8",
    Token.Name.Function: "#1757ac",
    Token.String: "#0f6a2e",
    Token.Comment: "#5d6878",
    Token.Name.Decorator: "#a8430f",
    Token.Number: "#a8430f",
}


@dataclasses.dataclass(frozen=True)
class Say:
    """One paragraph of the talk. `spoken` respells it for the voice, sentence for sentence ("launch dot pie")."""

    key: str
    text: str
    gap: float = 0.45
    spoken: str = ""


@dataclasses.dataclass(frozen=True)
class _Sentence:
    text: str
    start: float
    end: float


class Talk:
    """The spoken track, and when each word of it is said."""

    def __init__(self, name: str, lines: list[Say], *, voice: str = "af_heart", speed: float = 1.1) -> None:
        """Speak `lines`, or reuse the last recording when nothing changed."""
        self.name = name
        self._folder = _HERE / name
        shutil.copytree(_HERE / "assets", self._folder / "assets", dirs_exist_ok=True)
        starts, self.total = self._record(lines, voice=voice, speed=speed)
        audio, _ = soundfile.read(self._folder / "assets/voice.wav")
        self._sentences = {
            line.key: _split(line, audio=audio, start=start, end=end)
            for line, (start, end) in zip(lines, starts, strict=True)
        }

    def start(self, key: str) -> float:
        """When a paragraph starts."""
        return self._sentences[key][0].start

    def at(self, key: str, phrase: str) -> float:
        """Roughly when `phrase` is said, in the caption's spelling."""
        for sentence in self._sentences[key]:
            if phrase in sentence.text:
                part = sentence.text.index(phrase) / len(sentence.text)
                return sentence.start + (sentence.end - sentence.start) * part
        raise KeyError(f"{key!r} never says {phrase!r}")

    def captions(self) -> list[_Sentence]:
        """Every sentence in order."""
        return list(itertools.chain.from_iterable(self._sentences.values()))

    def _record(self, lines: list[Say], *, voice: str, speed: float) -> tuple[list[tuple[float, float]], float]:
        script = json.dumps([[line.spoken or line.text, line.gap] for line in lines] + [voice, speed])
        saved = self._folder / "voice.json"
        if saved.exists() and (last := json.loads(saved.read_text()))["script"] == script:
            return [tuple(pair) for pair in last["times"]], last["total"]

        import kokoro_onnx  # slow to load, and most runs reuse the recording

        speaker = kokoro_onnx.Kokoro(str(_HERE / "kokoro.onnx"), str(_HERE / "voices.bin"))
        now, times, audio = 0.5, [], [np.zeros(RATE // 2)]
        for line in lines:
            spoken, _ = speaker.create(line.spoken or line.text, voice=voice, speed=speed, lang="en-us")
            loud = np.flatnonzero(abs(spoken) > 0.01)
            spoken = spoken[max(0, loud[0] - 400) : loud[-1] + 1500]
            spoken = spoken * (0.09 / np.sqrt((spoken**2).mean()))
            seconds = len(spoken) / RATE
            times.append((now, now + seconds))
            audio += [spoken, np.zeros(int(line.gap * RATE))]
            now += seconds + line.gap
        audio.append(np.zeros(RATE))

        total = round(now + 1, 2)
        track = np.clip(np.concatenate(audio), -1, 1).astype("float32")
        soundfile.write(self._folder / "assets/voice.wav", track, RATE)
        saved.write_text(json.dumps({"script": script, "times": times, "total": total}))
        return times, total


@dataclasses.dataclass(frozen=True)
class CodeRow:
    """One line of code. `kind` is "new", "gone" or "same"."""

    number: int | None
    html: str
    kind: str


def diff(repo: str, *, base: str, head: str, path: str, first: int, last: int, keep_gone: int = 3) -> list[CodeRow]:
    """Lines `first` to `last` of the file at `head`, marked against `base`, with what was removed among them.

    A removed block longer than `keep_gone` lines is cut short, saying how many more there were. One that starts above
    `first` is only counted.
    """
    old, new = _file(repo, base, path), _file(repo, head, path)
    old_html, new_html = _highlight(path, old), _highlight(path, new)
    rows: list[CodeRow] = []
    matcher = difflib.SequenceMatcher(None, old.split("\n"), new.split("\n"), autojunk=False)
    for tag, old_start, old_end, new_start, new_end in matcher.get_opcodes():
        removed = old_end - old_start if tag in ("delete", "replace") else 0
        if removed and new_start + 1 < first <= new_end:
            rows.append(CodeRow(None, f'<span class="more">… {removed} lines removed, starting above</span>', "gone"))
        elif removed and first <= new_start + 1 <= last:
            rows += [CodeRow(n + 1, old_html[n], "gone") for n in range(old_start, min(old_end, old_start + keep_gone))]
            if (more := removed - keep_gone) > 0:
                rows.append(CodeRow(None, f'<span class="more">… {more} more lines removed</span>', "gone"))
        kind = "same" if tag == "equal" else "new"
        rows += [CodeRow(n + 1, new_html[n], kind) for n in range(new_start, new_end) if first <= n + 1 <= last]
    return rows


@dataclasses.dataclass(frozen=True)
class Fact:
    """One row of a decision card, such as "Instead of" or "Price". `bad` paints it red."""

    label: str
    text: str
    at: float
    bad: bool = False


@dataclasses.dataclass(frozen=True)
class Reveal:
    """Text that appears at a time."""

    text: str
    at: float


class Video:
    """The visuals, laid over a talk. Decisions and pictures come first, then code, then the closing."""

    def __init__(self, talk: Talk, *, chapters: list[tuple[str, str]]) -> None:
        """`chapters` pairs each name in the top bar with the paragraph that starts it."""
        self._talk = talk
        self._body: list[str] = []
        self._code: list[str] = []
        self._style: list[str] = []
        self._script: list[str] = []
        self._chapters = [(name, max(0.0, talk.start(key) - 0.3)) for name, key in chapters]
        self._count = itertools.count()
        self._last_code: str | None = None
        self._closing: list[str] = []

    def picture(self, *, body: str, style: str, script: str) -> None:
        """Your own drawing on the dark stage: HTML, CSS, and calls to `on`, `off`, `wipe` or `tl` (GSAP).

        Decision cards cover the left half, from 90 to 910 pixels, so draw to the right of that while one is up.
        """
        self._body.append(body)
        self._style.append(style)
        self._script.append(script)

    def decision(
        self,
        number: int,
        title: str,
        facts: list[Fact],
        *,
        verdict: Reveal,
        show: float,
        hide: float,
        yours: bool = False,
    ) -> None:
        """A card with a decision's alternative, gain and price. Four facts fit. `yours` marks the reader's call."""
        card, look = f"card{number}", " yours" if yours else ""
        beside = " beside" if len(facts) > 3 else ""
        rows = ""
        for index, fact in enumerate(facts):
            bad = " bad" if fact.bad else ""
            rows += f'<div class="fact{bad}" id="{card}f{index}"><b>{fact.label}</b>{html.escape(fact.text)}</div>'
            self._on(f"#{card}f{index}", fact.at)
        self._body.append(
            f'<div class="card{look}" id="{card}"><div class="title"><i>{number}</i>{html.escape(title)}</div>{rows}'
            f'<div class="verdict{beside}" id="{card}v">{html.escape(verdict.text)}</div></div>'
        )
        self._on(f"#{card}", show)
        self._on(f"#{card}v", verdict.at)
        self._script.append(f'off("#{card}",{hide:.2f});')

    def code(
        self,
        rows: list[CodeRow],
        *,
        file: str,
        label: str,
        show: float,
        focus: tuple[int, int],
        focus_at: float,
        notes: dict[int, str] | None = None,
        notes_at: float = 0,
        yours: bool = False,
    ) -> None:
        """A few lines of code (up to 11) that dim at `focus_at`, except the first to last line numbers in `focus`.

        Lines removed just before or among those stay bright too. `label` says which decision or part the code belongs
        to. `notes` puts a plain-words gloss beside a line, by its number.
        """
        if len(rows) > 11:
            raise ValueError(f"{file}: {len(rows)} rows, 11 fit")
        scene, notes = f"code{next(self._count)}", notes or {}
        bright = _bright(rows, focus)
        longest = max(len(html.unescape(re.sub("<[^>]+>", "", rows[index].html))) for index in bright)
        size = min(30, int(1760 / (max(longest, 1) * 0.6)))
        lines = ""
        for index, row in enumerate(rows):
            dim = "" if index in bright else f" dim-{scene}"
            mark = {"new": "+", "gone": "−"}.get(row.kind, "")
            noted = row.kind != "gone" and row.number in notes
            note = f'<em class="note note-{scene}">{html.escape(notes[row.number])}</em>' if noted else ""
            lines += (
                f'<div class="line {row.kind}{dim}"><b>{row.number or ""}</b><u>{mark}</u>'
                f"<code>{row.html or ' '}</code>{note}</div>"
            )
        top = _CODE_TOP + (CAPTION_TOP - 28 - _CODE_TOP - len(rows) * _LINE) // 2
        self._code.append(
            f'<div class="scene" id="{scene}"><div class="file"><code>{file}</code>'
            f'<span class="{"yours" if yours else ""}">{html.escape(label)}</span></div>'
            f'<div class="lines" style="top:{top}px;font-size:{size}px">{lines}</div></div>'
        )

        if self._last_code is None:
            self._script.append(f'fade("#codes",{show:.2f});tl.set(".nav b",{{color:"#17202e"}},{show + 0.1:.2f});')
        self._script.append(f'fade("#{scene}",{show:.2f});')
        if self._last_code:
            self._script.append(f'tl.set("#{self._last_code}",{{opacity:0}},{show + 0.31:.2f});')
        if len(bright) < len(rows):
            self._script.append(f'tl.to(".dim-{scene}",{{opacity:.28,duration:.35}},{focus_at:.2f});')
        if notes:
            self._script.append(f'on(".note-{scene}",{notes_at:.2f},.3,{{x:-14,y:0,stagger:.3}});')
        self._last_code = scene

    def closing(
        self,
        *,
        checked: list[Reveal],
        unsure: list[Reveal],
        unsure_at: float,
        question: Reveal,
        detail: Reveal,
        steps: list[Reveal],
        ask_at: float,
    ) -> None:
        """What you ran and what you're less sure about, then the question for the reader and what they do next."""
        proof = [("✓", "sure", reveal) for reveal in checked] + [("?", "", reveal) for reveal in unsure]
        rows = "".join(
            f'<div class="doubt {look}" id="doubt{n}"><i>{mark}</i>{html.escape(reveal.text)}</div>'
            for n, (mark, look, reveal) in enumerate(proof)
        )
        nexts = "".join(f'<span id="step{n}">{n + 1}. {html.escape(s.text)}</span>' for n, s in enumerate(steps))
        self._closing.append(
            f'<div class="end" id="unsure"><h2>How sure I am</h2>{rows}</div>'
            f'<div class="end ask" id="ask"><h2 id="question">{html.escape(question.text)}</h2>'
            f'<p id="detail">{html.escape(detail.text)}</p><div class="steps">{nexts}</div></div>'
        )
        self._script.append(f'fade("#unsure",{unsure_at:.2f});tl.set(".nav b",{{color:"#fff"}},{unsure_at + 0.1:.2f});')
        self._script.append(f'fade("#ask",{ask_at:.2f});tl.set(".nav b",{{color:"#2a2000"}},{ask_at + 0.1:.2f});')
        for index, (_, _, reveal) in enumerate(proof):
            self._on(f"#doubt{index}", reveal.at)
        for selector, reveal in [("#question", question), ("#detail", detail)]:
            self._on(selector, reveal.at)
        for index, step in enumerate(steps):
            self._on(f"#step{index}", step.at)

    def save(self) -> None:
        """Write the page to render, and print the times worth looking at: the end of every sentence."""
        captions, total = self._talk.captions(), self._talk.total
        spoken = "".join(
            f'<div class="caption" id="cap{n}">{html.escape(c.text)}</div>' for n, c in enumerate(captions)
        )
        for index, caption in enumerate(captions):
            self._script.append(f'on("#cap{index}",{caption.start - 0.08:.2f},.2,{{y:0}});')
            if index + 1 < len(captions):
                # Never before its own fade-in ends, or a very short sentence would stay on screen.
                gone = max(captions[index + 1].start - 0.16, caption.start + 0.13)
                self._script.append(f'off("#cap{index}",{gone:.2f},.08);')

        ends = [start for _, start in self._chapters[1:]] + [total]
        nav = ""
        for index, ((name, start), end) in enumerate(zip(self._chapters, ends, strict=True)):
            nav += f'<div><span><i id="bar{index}"></i></span><b>{html.escape(name)}</b></div>'
            grow = f'{{scaleX:1,duration:{end - start:.2f},ease:"none"}}'
            self._script.append(f'tl.fromTo("#bar{index}",{{scaleX:0}},{grow},{start:.2f});')

        page = _PAGE.format(
            width=WIDTH,
            height=HEIGHT,
            total=total,
            style=_STYLE + "".join(self._style),
            stage="".join(self._body),
            codes="".join(self._code),
            closing="".join(self._closing),
            nav=nav,
            captions=spoken,
            script=_SCRIPT + "".join(self._script),
        )
        (_HERE / self._talk.name / "index.html").write_text(page)
        print(f"{total // 60:.0f}:{total % 60:04.1f}", " ".join(f"{n} {s:.0f}s" for n, s in self._chapters))
        print(",".join(f"{caption.end - 0.25:.1f}" for caption in captions))

    def _on(self, selector: str, at: float) -> None:
        self._script.append(f'on("{selector}",{at:.2f});')


def _bright(rows: list[CodeRow], focus: tuple[int, int]) -> range:
    """The rows for the line numbers in `focus`, with any removed lines just before or among them."""
    first, last = (
        next(index for index, row in enumerate(rows) if row.kind != "gone" and row.number == number) for number in focus
    )
    while first and rows[first - 1].kind == "gone":
        first -= 1
    return range(first, last + 1)


def _split(line: Say, *, audio: np.ndarray, start: float, end: float) -> list[_Sentence]:
    """Time each sentence: guess from its length, then move to the nearest real pause in the voice."""
    shown, spoken = _SENTENCE_END.split(line.text), _SENTENCE_END.split(line.spoken or line.text)
    if len(shown) != len(spoken):
        raise ValueError(f"{line.key}: the caption and the spoken text have different sentences")

    pauses = _pauses(audio, start=start + 0.3, end=end - 0.2)
    edges = [start]
    for index, sentence in enumerate(spoken[:-1]):
        letters, after = sum(map(len, spoken[index:])), len(spoken) - index - 2
        guess = edges[-1] + (end - edges[-1]) * len(sentence) / letters
        # Each sentence end needs a later pause than the one before, and leaves one for every sentence still to come.
        pauses = [pause for pause in pauses if pause[0] > edges[-1]]
        if choices := pauses[: len(pauses) - after]:
            # A long pause a little further off is a likelier sentence end than a short one nearby.
            _, guess = min(
                choices, key=lambda pause, near=guess: abs(pause[0] - near) + 4 * max(0, 0.3 - (pause[1] - pause[0]))
            )
        edges.append(guess)
    edges.append(end)
    return [_Sentence(text, *pair) for text, pair in zip(shown, itertools.pairwise(edges), strict=True)]


def _pauses(audio: np.ndarray, *, start: float, end: float) -> list[tuple[float, float]]:
    """Silences of 0.14 seconds or more."""
    step = RATE // 100
    quiet = [abs(audio[at : at + step]).max() < 0.012 for at in range(int(start * RATE), int(end * RATE) - step, step)]
    pauses, at = [], 0
    for is_quiet, run in itertools.groupby(quiet):
        length = len(list(run))
        if is_quiet and length >= 14:
            pauses.append((start + at / 100, start + (at + length) / 100))
        at += length
    return pauses


def _file(repo: str, commit: str, path: str) -> str:
    """The file at a commit, or nothing when it didn't exist yet."""
    found = subprocess.run(["git", "-C", repo, "show", f"{commit}:{path}"], capture_output=True, text=True, check=False)
    if found.returncode and "exist" not in found.stderr:
        raise RuntimeError(found.stderr)
    return found.stdout


def _highlight(path: str, source: str) -> list[str]:
    try:
        lexer = pygments.lexers.get_lexer_for_filename(path, stripnl=False, ensurenl=False)
    except pygments.util.ClassNotFound:
        lexer = pygments.lexers.TextLexer(stripnl=False, ensurenl=False)
    lines = [""]
    for token, text in pygments.lex(source, lexer):
        color = next((_COLORS[kind] for kind in reversed(token.split()) if kind in _COLORS), None)
        for index, part in enumerate(text.split("\n")):
            if index:
                lines.append("")
            if part:
                part = html.escape(part)
                lines[-1] += f'<span style="color:{color}">{part}</span>' if color else part
    return lines


_SCRIPT = """window.__timelines=window.__timelines||{};const tl=gsap.timeline({paused:true});
const on=(s,t,d=.4,o={})=>{const{stagger,...from}=o;tl.fromTo(s,{opacity:0,y:18,...from},{opacity:1,x:0,y:0,duration:d,stagger:stagger||0,ease:"power3.out"},t)};
const off=(s,t,d=.25)=>tl.to(s,{opacity:0,duration:d},t);
const fade=(s,t)=>tl.fromTo(s,{opacity:0},{opacity:1,duration:.3},t);
const wipe=(s,t,d)=>tl.fromTo(s,{clipPath:"inset(0 100% 0 0)"},{clipPath:"inset(0 0% 0 0)",duration:d,ease:"none"},t);
"""  # noqa: E501

_STYLE = """
@font-face{font-family:Inter;src:url(assets/inter-latin-wght-normal.woff2);font-weight:100 900}
@font-face{font-family:Mono;src:url(assets/jetbrains-mono-latin-400-normal.woff2);font-weight:400}
@font-face{font-family:Mono;src:url(assets/jetbrains-mono-latin-700-normal.woff2);font-weight:700}
*{margin:0;padding:0;box-sizing:border-box}
i,em{font-style:normal}
#root{position:relative;overflow:hidden;background:#0f3350;color:#fff;font-family:Inter}
#stage,#codes{position:absolute;inset:0}
#codes{background:#fff;opacity:0;color:#17202e}
.card{position:absolute;left:90px;top:150px;width:820px;opacity:0}
.title{display:flex;align-items:center;gap:28px;font-size:66px;font-weight:750;letter-spacing:-.02em;margin-bottom:30px}
.title i{width:88px;height:88px;border-radius:24px;background:#fff6e5;color:#17324a;display:grid;place-items:center;
  font-size:52px;font-weight:800}
.card.yours .title i,.card.yours .verdict{background:#ffd166;color:#2a2000}
.fact{background:#17486b;border-radius:20px;padding:18px 30px;margin-bottom:16px;font-size:37px;font-weight:600;
  line-height:1.25}
.fact b{display:block;font-size:28px;color:#a9cbe2;font-weight:600}
.fact.bad{background:#5b1f2b}.fact.bad b{color:#ffc1ba}
.verdict{display:inline-block;margin-top:8px;background:#7dd3a0;color:#0d2b1a;border-radius:18px;padding:14px 30px;
  font-size:40px;font-weight:750}
.verdict.beside{position:absolute;right:0;top:6px;margin:0}
.shade{position:absolute;left:0;top:828px;width:1920px;height:252px;background:#092236}
.caption{position:absolute;left:90px;top:828px;height:252px;width:1640px;display:flex;align-items:center;font-size:46px;
  line-height:1.35;font-weight:550;opacity:0;text-wrap:pretty}
.nav{position:absolute;left:90px;right:90px;top:34px;display:flex;gap:20px}
.nav div{flex:1}
.nav span{display:block;height:8px;border-radius:4px;background:#8ba3b5;overflow:hidden}
.nav i{display:block;height:100%;background:#ffb020;transform-origin:0 0}
.nav b{display:block;margin-top:10px;font-size:28px;font-weight:650}
.scene{position:absolute;inset:0;opacity:0;background:#fff}
.file{position:absolute;left:90px;top:124px;display:flex;gap:22px;align-items:center}
.file code{font:700 34px Mono}
.file span{font-size:30px;font-weight:700;border-radius:30px;padding:10px 26px;background:#dbe7f7;color:#174a8c}
.file .yours{background:#ffe3a3;color:#4a3600}
.lines{position:absolute;left:0;width:1920px;font-family:Mono}
.line{height:52px;line-height:52px;display:flex;white-space:pre}
.line b{flex:none;width:96px;text-align:right;font-weight:400;color:#657184}
.line u{flex:none;width:44px;text-align:center;text-decoration:none;font-weight:700;color:#0f6a2e}
.line code{font-family:inherit}
.line.new{background:#e3f5e8}
.line.gone{background:#fde7e4}.line.gone u{color:#b3261e}.more{color:#8f2a22}
.note{font:600 32px/52px Inter;color:#8f3209;margin-left:60px}
.end{position:absolute;inset:0 0 auto 0;height:828px;background:#0f3350;opacity:0;padding:190px 90px 0}
.end h2{font-size:92px;letter-spacing:-.03em;line-height:1.08}
.doubt{display:flex;align-items:center;gap:34px;font-size:54px;font-weight:600;margin-top:50px}
.doubt i{flex:none;width:84px;height:84px;border-radius:50%;background:#ffd166;color:#2a2000;display:grid;
  place-items:center;font-weight:800}
.doubt.sure i{background:#7dd3a0;color:#0d2b1a}
.ask{background:#ffd166;color:#2a2000}
.ask h2{font-size:112px;max-width:1650px}
.ask p{font-size:50px;font-weight:600;margin-top:40px}
.steps{display:flex;gap:26px;margin-top:56px}
.steps span{background:#2a2000;color:#fff;border-radius:22px;padding:22px 38px;font-size:42px;font-weight:650}
"""

_PAGE = """<!doctype html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width={width}, height={height}"><script src="assets/gsap.min.js"></script>
<style>{style}</style></head><body>
<div id="root" data-composition-id="main" data-start="0" data-duration="{total}" data-width="{width}"
  data-height="{height}" style="width:{width}px;height:{height}px">
<audio id="voice" src="assets/voice.wav" data-start="0" data-duration="{total}" data-track-index="1"></audio>
<div id="stage">{stage}</div><div id="codes">{codes}</div>{closing}
<div class="shade"></div><div class="nav">{nav}</div>{captions}</div>
<script>{script}window.__timelines["main"]=tl;tl.seek(0);</script></body></html>
"""
