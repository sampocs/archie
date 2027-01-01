"""The story list, the current place and what was heard. The model tells the stories; code keeps the place."""

import asyncio
import dataclasses
import re
import time
from collections.abc import Callable
from typing import Any

from call_archie import events, library, prompts, turns

# A story counts as heard once this many of its sentences have played.
_HEARD_SENTENCES = 2
# Or once a telling this long has finished uncut, for one told in a single long sentence.
_HEARD_WORDS = 20
# Silence before the next story, after a story and after an answer.
_GAP_AFTER_STORY_SECS = 2.0
_GAP_AFTER_ANSWER_SECS = 4.0
_GAP_BEFORE_FIRST_SECS = 0.3
# Silence, with nothing left to tell, before asking if anyone is there, and again before hanging up.
_STILL_THERE_SECS = 8.0
# A story the model never manages to say is given up on, or it would be asked for forever.
_MAX_TRIES = 2
_TICK_SECS = 0.2
# Headlines of one story across two versions of the brief share at least this much of their words.
_SAME_HEADLINE = 0.3
_FILLER = frozenset("a an and as at by for from in into is its of on or over says that the to with".split())


@dataclasses.dataclass(frozen=True)
class Heard:
    """A story heard on some call, as remembered."""

    headline: str
    source_ids: tuple[str, ...]


def same_story(story: library.Story, heard: Heard) -> bool:
    """Whether a story in today's brief is one already heard.

    The brief is rewritten during the day, so the headline changes. One newsletter holds many stories, so sharing a
    newsletter isn't enough either: it takes both.
    """
    if not set(story.source_ids) & set(heard.source_ids):
        return False
    new, old = _words(story.headline), _words(heard.headline)
    return bool(new | old) and len(new & old) / len(new | old) >= _SAME_HEADLINE


class NewsDesk:
    """The place in today's stories. It follows the call's events to see what was actually heard."""

    def __init__(
        self,
        *,
        stories: list[library.Story],
        heard: list[Heard],
        call_events: events.Events,
        on_heard: Callable[[Heard], None],
    ) -> None:
        """Start before the first story, skipping ones heard on earlier calls."""
        self.stories = stories
        self.heard = {index for index, story in enumerate(stories) if any(same_story(story, old) for old in heard)}
        # Heard or skipped on this call: the radio doesn't come back to these on its own.
        self._done = set(self.heard)
        self._events = call_events
        self._on_heard = on_heard
        self.current: int | None = None
        self.paused = False
        # Called with the index of each story as it starts being told.
        self.on_story: Callable[[int], None] = lambda index: None

        self._sentences = 0
        self._words = 0
        self._cut = False
        # The reply on its way, or being said, is a story; decides how long the silence after it lasts.
        self._telling = False
        self._said_story = False
        self._tries = 0
        self._speaking = False

    def upcoming(self) -> int | None:
        """The story the radio would tell now: the current one if it was never heard, else the next one."""
        if self.current is not None and self.current not in self._done:
            return self.current
        return self._after_current()

    def advance(self, *, by: str) -> dict[str, Any] | None:
        """Leave the current story for the next one, or None when there is none left."""
        if self.current is not None:
            self._done.add(self.current)
        index = self._after_current()
        return None if index is None else self.tell(index, by=by)

    def tell(self, index: int, *, by: str) -> dict[str, Any]:
        """Move to story `index` and return what the model needs to tell it."""
        story = self.stories[index]
        self._tries = self._tries + 1 if index == self.current and by == "radio" else 0
        if self._tries + 1 >= _MAX_TRIES:
            self._done.add(index)
        self.current = index
        self.paused = False
        self._telling = True
        self._sentences = self._words = 0
        self._cut = False
        self._events.emit(events.Kind.STORY, number=index + 1, total=len(self.stories), headline=story.headline, by=by)
        self.on_story(index)
        return {
            "number": index + 1,
            "of": len(self.stories),
            "headline": story.headline,
            "what_happened": story.body,
            "why_it_matters": story.why,
            "more": story.detail,
        }

    def gap_secs(self) -> float:
        """How long the silence before the next story should be."""
        if self.current is None:
            return _GAP_BEFORE_FIRST_SECS
        return _GAP_AFTER_STORY_SECS if self._said_story else _GAP_AFTER_ANSWER_SECS

    def on_event(self, event: events.Event) -> None:
        """Count what of the current story has played."""
        match event.kind:
            case events.Kind.BOT_STARTED:
                self._speaking = True
                self._said_story = self._telling
            case events.Kind.TRANSCRIPT:
                # The caller has moved on, so what is said next answers them and isn't the story. A listening noise
                # over Archie changes nothing.
                if not self._speaking or not turns.is_only_acknowledgement(event.data["text"]):
                    self._telling = False
            case events.Kind.WORD if self._telling:
                self._said_story = True
                self._words += 1
                self._sentences += bool(re.search(r"[.?!][\"')]?$", event.data["text"]))
                if self._sentences >= _HEARD_SENTENCES:
                    self._mark_heard()
            case events.Kind.INTERRUPTION:
                self._cut = True
                self._telling = False
            case events.Kind.BOT_STOPPED:
                self._speaking = False
                if self._telling and self._words >= _HEARD_WORDS and not self._cut:
                    self._mark_heard()

    def _mark_heard(self) -> None:
        if self.current is None:
            return
        self._done.add(self.current)
        if self.current in self.heard:
            return
        self.heard.add(self.current)
        story = self.stories[self.current]
        self._on_heard(Heard(headline=story.headline, source_ids=story.source_ids))
        self._events.emit(events.Kind.STORY_HEARD, number=self.current + 1)

    def _after_current(self) -> int | None:
        start = -1 if self.current is None else self.current
        order = [*range(start + 1, len(self.stories)), *range(0, max(start, 0))]
        return next((index for index in order if index not in self._done), None)


class Radio:
    """Keeps the show going: after enough silence, the next story, and at the very end a goodbye."""

    def __init__(
        self,
        desk: NewsDesk,
        *,
        busy: Callable[[], bool],
        tell: Callable[[str], None],
        say: Callable[[str], None],
        hang_up: Callable[[], None],
    ) -> None:
        """`busy` is true while anyone is talking or Archie is working on a reply."""
        self._desk = desk
        self._busy = busy
        self._tell = tell
        self._say = say
        self._hang_up = hang_up
        self._quiet_since = time.monotonic()
        self._asked = False
        # Nothing moves until the greeting is over, or its words would count as the first story's.
        self._greeted = False

    def on_event(self, event: events.Event) -> None:
        """Note the end of the greeting, and that hearing from the caller again means they are still there."""
        if event.kind is events.Kind.BOT_STOPPED:
            self._greeted = True
        if event.kind in (events.Kind.USER_SAID, events.Kind.TRANSCRIPT):
            self._asked = False

    async def run(self) -> None:
        """Watch for silence until cancelled or the call is hung up."""
        while True:
            await asyncio.sleep(_TICK_SECS)
            if self._tick():
                return

    def _tick(self) -> bool:
        """Act if it has been quiet long enough. True once the call is over."""
        now = time.monotonic()
        if self._busy() or not self._greeted:
            self._quiet_since = now
            return False
        quiet = now - self._quiet_since
        index = self._desk.upcoming()

        if index is not None:
            if self._desk.paused or quiet < self._desk.gap_secs():
                return False
            self._quiet_since = now
            self._tell(prompts.story_note(self._desk.tell(index, by="radio")))
            return False

        # A caller who asked for quiet gets it. Pipecat's idle timeout and the call's time limit still apply.
        if self._desk.paused or quiet < _STILL_THERE_SECS:
            return False
        self._quiet_since = now
        if self._asked:
            self._say(prompts.GOODBYE)
            self._hang_up()
            return True
        self._asked = True
        self._say(prompts.STILL_THERE)
        return False


def _words(headline: str) -> set[str]:
    return set(re.findall(r"[a-z0-9]+", headline.lower())) - _FILLER
