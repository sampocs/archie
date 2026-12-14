"""`find_cards` on seeded cards: meaning search over lazily made card embeddings, the keyword fallback, and its
inputs. No model is called; OpenAI embeddings are replayed from recorded real responses.

Re-record a cassette by deleting it and running `uv run pytest services/api/tests/e2e/test_card_search_e2e.py
--record-mode=once -m postgres` with TEST_DATABASE_URL set (needs OPENAI_API_KEY; well under a cent).
"""

from __future__ import annotations

import datetime
import json
import os
import pathlib
import uuid
from dataclasses import dataclass
from typing import Any

import pytest
import sqlalchemy
import sqlalchemy.orm
from archie_api.ask import card_search, edit_tools
from archie_db import changes, models, session
from archie_llm import llm
from archie_shared import config
from archie_testing import recording
from archie_testing.harness import LiveStack

pytestmark = pytest.mark.postgres

CASSETTE_DIR = pathlib.Path(__file__).parent / "cassettes"
# A card and its reworded twin from another source share no words, so only meaning can pair them.
FEES = ("What do low fees do over decades?", "They compound into large differences.")
TWIN = (
    "Why do small yearly costs matter so much to a long-term investor?",
    "Charges snowball, eating a big share of returns.",
)
RATE = ("What rate does the Fed set for overnight loans between banks?", "The federal funds rate.")
STARCH = ("Which enzyme in saliva starts breaking down starch?", "Amylase.")
PICKERS = ("Why do index funds beat most stock pickers?", "They cost less and don't try to time the market.")
TWIN_LAST_REVIEW = datetime.datetime(2026, 12, 1, 9, 30, tzinfo=datetime.UTC)
# The answer RATE's card is rewritten to, so the next search embeds it again.
NEW_RATE_ANSWER = "The federal funds rate, its target for overnight interbank lending."


@dataclass(frozen=True)
class Deck:
    """A user's cards: fees (index funds article), its twin and rate (investing basics), starch (a topic's)."""

    user_id: int
    index_funds_id: uuid.UUID
    fees_id: uuid.UUID
    twin_id: uuid.UUID
    rate_id: uuid.UUID
    starch_id: uuid.UUID
    topic_id: uuid.UUID
    primer_id: uuid.UUID


def _replay(request: pytest.FixtureRequest, cassette: str) -> Any:
    recorder = recording.vcr_for(request, cassette_dir=CASSETTE_DIR)
    recorder.ignore_localhost = True
    return recorder.use_cassette(f"{cassette}.yaml", allow_playback_repeats=False)


def _source(db: sqlalchemy.orm.Session, *, user_id: int, title: str) -> uuid.UUID:
    url = f"https://example.com/{uuid.uuid4()}"
    source = models.Source(
        id=uuid.uuid4(), user_id=user_id, url=url, normalized_url=url, title=title,
        kind=models.SourceKind.ARTICLE.value, state=models.SourceState.CONSUMED.value,
        intent=models.SourceIntent.FINISHED.value, change_seq=changes.next_change_seq(),
    )  # fmt: skip
    db.add(source)
    db.flush()
    return source.id


def _card(db: sqlalchemy.orm.Session, *, user_id: int, text: tuple[str, str], **origin: Any) -> uuid.UUID:
    question, answer = text
    card = models.Card(
        id=uuid.uuid4(), user_id=user_id, kind=models.CardKind.CONCEPT.value, question=question, answer=answer,
        change_seq=changes.next_change_seq(), **origin,
    )  # fmt: skip
    db.add(card)
    db.flush()
    return card.id


def _seed(engine: sqlalchemy.Engine, *, user_id: int) -> Deck:
    with sqlalchemy.orm.Session(engine) as db:
        changes.lock_user_writes(db, user_id)
        index_funds = _source(db, user_id=user_id, title="How index funds work")
        basics = _source(db, user_id=user_id, title="Investing basics")
        topic = models.Topic(
            id=uuid.uuid4(), user_id=user_id, domain="Biology", name="Digestion", origin=models.TopicOrigin.USER.value,
            change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(topic)
        db.flush()
        primer = models.TopicPrimer(
            id=uuid.uuid4(), user_id=user_id, topic_id=topic.id, version=1, is_current=True,
            content={"markdown": "## Digestion"}, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(primer)
        db.flush()
        deck = Deck(
            user_id=user_id,
            index_funds_id=index_funds,
            fees_id=_card(db, user_id=user_id, text=FEES, source_id=index_funds),
            twin_id=_card(
                db,
                user_id=user_id,
                text=TWIN,
                source_id=basics,
                reps=4,
                last_review_at=TWIN_LAST_REVIEW,
                fsrs_state=models.FsrsState.REVIEW.value,
            ),  # fmt: skip
            rate_id=_card(db, user_id=user_id, text=RATE, source_id=basics),
            starch_id=_card(db, user_id=user_id, text=STARCH, topic_primer_id=primer.id),
            topic_id=topic.id,
            primer_id=primer.id,
        )
        db.commit()
    return deck


def _find(engine: sqlalchemy.Engine, *, user_id: int, openai_key: str | None, **tool_input: Any) -> Any:
    """The tool's parsed result, or its error text."""
    context = edit_tools.ToolContext(user_id=user_id, conversation_id=uuid.uuid4(), openai_key=openai_key)
    outcome = edit_tools.run(
        engine, context=context, tool_use_id="t", name=edit_tools.FIND_CARDS,
        tool_input={"query": "", "item": None, "like_card_id": None, **tool_input},
    )  # fmt: skip
    if outcome.result.get("is_error"):
        return outcome.result["content"]
    return json.loads(outcome.result["content"])["cards"]


def _ids(cards: list[dict[str, Any]]) -> list[str]:
    return [card["id"] for card in cards]


def _embeddings(engine: sqlalchemy.Engine) -> dict[uuid.UUID, models.CardEmbedding]:
    with sqlalchemy.orm.Session(engine) as db:
        rows = db.scalars(sqlalchemy.select(models.CardEmbedding)).all()
        db.expunge_all()
    return {row.card_id: row for row in rows}


def _embed_calls(engine: sqlalchemy.Engine) -> int:
    with sqlalchemy.orm.Session(engine) as db:
        return db.scalar(sqlalchemy.select(sqlalchemy.func.count()).where(models.LlmCall.step == llm.EMBED_STEP)) or 0


def _hash(text: tuple[str, str]) -> str:
    return card_search.content_hash(card_search.embedded_text(question=text[0], answer=text[1]))


def test_cards_like_one_are_found_by_meaning_and_only_new_or_changed_cards_are_embedded_again(
    live_stack: LiveStack, request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The fees card's reworded twin comes back by meaning, with its origin and review history; the card itself and
    unrelated cards don't. A later search embeds only the card whose text changed and the new one."""
    recording.use_recording_api_key(request, monkeypatch, env_names=(config.OPENAI_API_KEY_ENV,))
    openai_key = os.environ[config.OPENAI_API_KEY_ENV]
    user_id = int(live_stack.authed(live_stack.sign_in(is_whitelisted=True)).get("/me").json()["user_id"])
    engine = session.engine_for(live_stack.database_url)
    deck = _seed(engine, user_id=user_id)

    with _replay(request, "card_search"):
        like_fees = _find(engine, user_id=user_id, openai_key=openai_key, like_card_id=str(deck.fees_id))
        first_embeddings = _embeddings(engine)

        # The rate card is rewritten and a take card is added: only those two are embedded with the next query.
        with sqlalchemy.orm.Session(engine) as db:
            changes.lock_user_writes(db, user_id)
            db.get_one(models.Card, deck.rate_id).answer = NEW_RATE_ANSWER
            take = models.Take(
                id=uuid.uuid4(), user_id=user_id, kind=models.TakeKind.OPINION.value, title="Why I index",
                current_version=0, change_seq=changes.next_change_seq(),
            )  # fmt: skip
            db.add(take)
            db.flush()
            pickers_id = _card(db, user_id=user_id, text=PICKERS, take_id=take.id)
            db.commit()
        by_query = _find(engine, user_id=user_id, openai_key=openai_key, query="what investing costs add up to")

    assert like_fees[0] == {
        "id": str(deck.twin_id),
        "question": TWIN[0],
        "answer": TWIN[1],
        "from": "Investing basics",
        "reviews": 4,
        "last_reviewed": "2026-12-01",
    }
    assert str(deck.fees_id) not in _ids(like_fees)
    assert str(deck.starch_id) not in _ids(like_fees) and str(deck.rate_id) not in _ids(like_fees)
    assert {card_id: row.content_hash for card_id, row in first_embeddings.items()} == {
        deck.fees_id: _hash(FEES),
        deck.twin_id: _hash(TWIN),
        deck.rate_id: _hash(RATE),
        deck.starch_id: _hash(STARCH),
    }

    second_embeddings = _embeddings(engine)
    assert second_embeddings[deck.rate_id].content_hash == _hash((RATE[0], NEW_RATE_ANSWER))
    assert second_embeddings[pickers_id].content_hash == _hash(PICKERS)
    for unchanged in (deck.fees_id, deck.twin_id, deck.starch_id):
        assert second_embeddings[unchanged].updated_at == first_embeddings[unchanged].updated_at
    assert _embed_calls(engine) == 2

    # Both investing-cost cards answer the query by meaning alone (neither holds its words); digestion doesn't.
    assert {str(deck.fees_id), str(deck.twin_id)} <= set(_ids(by_query))
    assert str(deck.starch_id) not in _ids(by_query)
    assert next(card for card in by_query if card["id"] == str(pickers_id))["from"] == "Why I index"
    engine.dispose()


def test_without_a_key_or_when_embedding_fails_cards_are_found_by_their_words_only(
    live_stack: LiveStack, request: pytest.FixtureRequest
) -> None:
    """No key: a fees query finds only the card with that word, not its twin, and a card's own question words find no
    other card. A rejected embeddings call (recorded 401) falls back the same way and stores no embedding."""
    user_id = int(live_stack.authed(live_stack.sign_in(is_whitelisted=True)).get("/me").json()["user_id"])
    engine = session.engine_for(live_stack.database_url)
    deck = _seed(engine, user_id=user_id)

    assert _ids(_find(engine, user_id=user_id, openai_key=None, query="fees")) == [str(deck.fees_id)]
    assert _find(engine, user_id=user_id, openai_key=None, like_card_id=str(deck.fees_id)) == []

    with _replay(request, "card_search_rejected_key"):
        rejected = _find(engine, user_id=user_id, openai_key="sk-not-a-real-key", query="fees")
    assert _ids(rejected) == [str(deck.fees_id)]
    assert _embeddings(engine) == {} and _embed_calls(engine) == 0
    engine.dispose()


def test_a_failed_embedding_call_still_ranks_by_the_like_cards_stored_vector(
    live_stack: LiveStack, request: pytest.FixtureRequest
) -> None:
    """With vectors stored by an earlier search (stale hashes keep the recorded 401 request identical), a rejected call
    loses only the query's vector: the cards like the fees card still come back by meaning."""
    user_id = int(live_stack.authed(live_stack.sign_in(is_whitelisted=True)).get("/me").json()["user_id"])
    engine = session.engine_for(live_stack.database_url)
    deck = _seed(engine, user_id=user_id)
    shared_vector = [1.0] + [0.0] * (models.EMBEDDING_DIMENSIONS - 1)
    with sqlalchemy.orm.Session(engine) as db:
        db.add_all(
            [
                models.CardEmbedding(card_id=card_id, user_id=user_id, embedding=shared_vector, content_hash="stale")
                for card_id in (deck.fees_id, deck.twin_id)
            ]
        )
        db.commit()

    with _replay(request, "card_search_rejected_key"):
        found = _find(
            engine, user_id=user_id, openai_key="sk-not-a-real-key", query="fees", like_card_id=str(deck.fees_id)
        )

    assert _ids(found) == [str(deck.twin_id)]
    engine.dispose()


def test_find_cards_needs_something_to_look_for_and_a_live_owned_card_to_start_from(live_stack: LiveStack) -> None:
    """No words, item or card is an error, as is a card to start from that is unknown, removed or someone else's; an
    item alone lists its cards, a topic's named by the topic or its primer version."""
    user_id = int(live_stack.authed(live_stack.sign_in(is_whitelisted=True)).get("/me").json()["user_id"])
    other_id = int(live_stack.authed(live_stack.sign_in(apple_sub="other")).get("/me").json()["user_id"])
    engine = session.engine_for(live_stack.database_url)
    deck = _seed(engine, user_id=user_id)
    other_deck = _seed(engine, user_id=other_id)
    with sqlalchemy.orm.Session(engine) as db:
        changes.lock_user_writes(db, user_id)
        db.get_one(models.Card, deck.rate_id).deleted_at = sqlalchemy.func.now()
        db.commit()

    assert "Give some words" in _find(engine, user_id=user_id, openai_key=None, query="  ?  ")
    for refused in (uuid.uuid4(), deck.rate_id, other_deck.fees_id):
        error = _find(engine, user_id=user_id, openai_key=None, like_card_id=str(refused))
        assert error == f"There is no card with id {refused} among the owner's cards."

    for item_id in (deck.topic_id, deck.primer_id):
        listed = _find(engine, user_id=user_id, openai_key=None, item={"kind": "topic_primer", "id": str(item_id)})
        assert _ids(listed) == [str(deck.starch_id)] and listed[0]["from"] == "Digestion"
        assert listed[0]["reviews"] == 0 and listed[0]["last_reviewed"] is None
    by_source = _find(engine, user_id=user_id, openai_key=None, item={"kind": "source", "id": str(deck.index_funds_id)})
    assert _ids(by_source) == [str(deck.fees_id)]
    engine.dispose()
