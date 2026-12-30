"""Keeping the place in the news: what counts as the same story, and what counts as heard."""

import asyncio

from call_archie import events, library, news

STORIES = [
    library.Story("Invented bridge opens in Testville", "Body.", "Why.", "Detail.", ("a",)),
    library.Story("Robot gardener wins a prize", "Body.", "Why.", "Detail.", ("a",)),
]


def _desk(heard: list[news.Heard], saved: list[news.Heard]) -> tuple[news.NewsDesk, events.Events]:
    call_events = events.Events()
    desk = news.NewsDesk(stories=STORIES, heard=heard, call_events=call_events, on_heard=saved.append)
    call_events.listen(desk.on_event)
    return desk, call_events


def _say(call_events: events.Events, words: str) -> None:
    call_events.emit(events.Kind.BOT_STARTED)
    for word in words.split():
        call_events.emit(events.Kind.WORD, text=word)


def test_a_rewritten_headline_is_the_same_story_but_its_neighbour_is_not() -> None:
    """Both stories came from one newsletter, so the newsletter alone can't tell them apart."""
    heard = news.Heard(headline="Testville opens its invented bridge", source_ids=("a", "b"))

    assert news.same_story(STORIES[0], heard)
    assert not news.same_story(STORIES[1], heard)


def test_a_story_cut_off_early_is_told_again_and_a_heard_one_is_not() -> None:
    """The radio comes back to what never played."""

    async def scenario() -> None:
        saved: list[news.Heard] = []
        desk, call_events = _desk([], saved)

        desk.tell(0, by="radio")
        _say(call_events, "Testville has a new")
        call_events.emit(events.Kind.INTERRUPTION)
        call_events.emit(events.Kind.BOT_STOPPED)
        await asyncio.sleep(0)
        assert desk.upcoming() == 0 and not saved

        desk.tell(0, by="radio")
        _say(call_events, "It opened today. People walked over it.")
        call_events.emit(events.Kind.INTERRUPTION)
        await asyncio.sleep(0)
        assert desk.upcoming() == 1 and [story.headline for story in saved] == [STORIES[0].headline]

    asyncio.run(scenario())


def test_the_answer_to_a_question_is_not_taken_for_the_story_it_replaced() -> None:
    """Asked before the story played, the answer's sentences must not mark that story heard."""

    async def scenario() -> None:
        saved: list[news.Heard] = []
        desk, call_events = _desk([], saved)

        desk.tell(0, by="radio")
        call_events.emit(events.Kind.TRANSCRIPT, text="wait, what time is it")
        _say(call_events, "It is noon. Lunch time.")
        call_events.emit(events.Kind.BOT_STOPPED)
        await asyncio.sleep(0)
        assert not saved and desk.upcoming() == 0

    asyncio.run(scenario())


def test_skipping_moves_on_without_marking_the_story_heard() -> None:
    """A skipped story stays unheard for the next call, and the radio doesn't go back to it on this one."""

    async def scenario() -> None:
        saved: list[news.Heard] = []
        desk, _ = _desk([], saved)

        desk.tell(0, by="radio")
        assert desk.advance(by="asked")["number"] == 2
        assert desk.advance(by="asked") is None
        assert desk.upcoming() is None and not saved

    asyncio.run(scenario())
