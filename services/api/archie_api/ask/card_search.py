"""`find_cards`' search: the owner's live cards ranked by meaning and by words, with where each came from.

Card embeddings are made lazily, here: a search that wants meaning embeds the owner's live cards whose embedding is
missing or out of date (their question or answer changed since) in the same embeddings request as the query text, then
upserts them in a short transaction. Cards are written in many places, and this covers all of them with no hooks. The
OpenAI call holds no transaction. Without a key, the search is by keyword only; when the call fails, the query's
words still rank by keyword and a card to start from still ranks by its already stored vector, which needs no call.

Keyword and meaning candidates are merged by reciprocal rank fusion, as library search merges passages
(`archie_db.search`); meaning candidates past `CARD_MEANING_MAX_DISTANCE` are dropped, so unrelated cards don't come
back just for being the nearest.
"""

from __future__ import annotations

import datetime
import hashlib
import uuid
from collections.abc import Sequence
from dataclasses import dataclass

import httpx
import sqlalchemy
import sqlalchemy.orm
from archie_db import card_rows, models, search, vector
from archie_llm import embeddings, llm
from archie_shared import logging
from sqlalchemy.dialects import postgresql

# With text-embedding-3-small, a card and its reworded twin measured cosine distance 0.37; a short query and the cards
# answering it 0.48-0.64, as did cards on related ideas; unrelated cards 0.72+. Looser than library search's 0.6,
# since a few words sit further from a card than from a passage.
CARD_MEANING_MAX_DISTANCE = 0.65
# The first search after deploy embeds the whole deck, in batches of `embeddings.MAX_BATCH`.
EMBED_TIMEOUT_SECONDS = 15
# What is embedded: the question and answer (the detail is long supporting lines, and the pair is what makes two cards
# the same card).
TEXT_SEPARATOR = "\n"

_logger = logging.get_logger(logging.LoggerName.API, "card_search")


@dataclass(frozen=True)
class CardQuery:
    """What to look for: words or a description (`query`, may be empty), cards like `like_card_id` (never the card
    itself), or both; `within` keeps only one item's cards."""

    user_id: int
    query: str
    like_card_id: uuid.UUID | None
    within: sqlalchemy.ColumnElement[bool] | None


@dataclass(frozen=True)
class FoundCard:
    """A found card, where it came from (None for a chat's), and how often the owner has reviewed it."""

    id: uuid.UUID
    question: str
    answer: str
    origin_title: str | None
    reviews: int
    last_reviewed: datetime.date | None


@dataclass(frozen=True)
class _CardText:
    card_id: uuid.UUID
    text: str


@dataclass(frozen=True)
class _Embedded:
    """The query's vector (None without query words) and the new vectors of the cards that needed one."""

    query: list[float] | None
    cards: list[tuple[_CardText, list[float]]]


def embedded_text(*, question: str, answer: str) -> str:
    """The text a card's embedding is made from."""
    return f"{question}{TEXT_SEPARATOR}{answer}"


def content_hash(text: str) -> str:
    """The hash stored with an embedding, to tell when the card's text changed since."""
    return hashlib.sha256(text.encode()).hexdigest()


def find(engine: sqlalchemy.Engine, *, card_query: CardQuery, openai_key: str | None, limit: int) -> list[FoundCard]:
    """The best `limit` cards for `card_query`, best first; only the item's cards by age when it has no words or card.

    `like_card_id` must name one of the user's live cards (the caller checked).
    """
    query = card_query.query if search.any_terms(card_query.query) else None
    wants_meaning = query is not None or card_query.like_card_id is not None
    # With no key the search is keyword-only; a failed call (None) still leaves the like card's stored vector usable.
    embedded = (
        _embed(engine, user_id=card_query.user_id, openai_key=openai_key, query=query)
        if openai_key is not None and wants_meaning
        else None
    )
    uses_stored_vectors = openai_key is not None

    with sqlalchemy.orm.Session(engine) as db:
        if embedded is not None and embedded.cards:
            _store(db, user_id=card_query.user_id, vectors=embedded.cards)
            db.commit()
        ranked = _ranked_ids(
            db, card_query=card_query, embedded=embedded, uses_stored_vectors=uses_stored_vectors, limit=limit
        )
        cards = {card.id: card for card in db.scalars(sqlalchemy.select(models.Card).where(models.Card.id.in_(ranked)))}
        return [_found(db, card=cards[card_id]) for card_id in ranked]


def _embed(engine: sqlalchemy.Engine, *, user_id: int, openai_key: str, query: str | None) -> _Embedded | None:
    """The query and every card that needs one embedded in one request (no session open); None when it failed."""
    stale = _stale_cards(engine, user_id=user_id)
    texts = ([query] if query is not None else []) + [card.text for card in stale]
    if not texts:
        return _Embedded(query=None, cards=[])

    context = llm.CallContext(user_id=user_id, source_id=None, job_id=None, step=llm.EMBED_STEP)
    _logger.info("Embedding %d cards for a card search", len(stale))
    try:
        vectors = embeddings.embed(
            engine, api_key=openai_key, context=context, texts=texts, timeout_seconds=EMBED_TIMEOUT_SECONDS
        )
    except (httpx.HTTPError, embeddings.EmbeddingError) as error:
        _logger.warning("Card search embedding failed, searching by keyword only: %r", error)
        return None

    card_vectors = vectors[1:] if query is not None else vectors
    return _Embedded(query=vectors[0] if query is not None else None, cards=list(zip(stale, card_vectors, strict=True)))


def _stale_cards(engine: sqlalchemy.Engine, *, user_id: int) -> list[_CardText]:
    """The user's live cards with no embedding or one of older text, ordered by text so the request is repeatable."""
    with sqlalchemy.orm.Session(engine) as db:
        rows = db.execute(
            sqlalchemy.select(
                models.Card.id, models.Card.question, models.Card.answer, models.CardEmbedding.content_hash
            )
            .outerjoin(models.CardEmbedding, models.CardEmbedding.card_id == models.Card.id)
            .where(models.Card.user_id == user_id, models.Card.deleted_at.is_(None))
        ).all()
    texts = [
        (_CardText(card_id=row.id, text=embedded_text(question=row.question, answer=row.answer)), row) for row in rows
    ]
    stale = [card for card, row in texts if content_hash(card.text) != row.content_hash]
    return sorted(stale, key=lambda card: (card.text, card.card_id))


def _store(db: sqlalchemy.orm.Session, *, user_id: int, vectors: Sequence[tuple[_CardText, list[float]]]) -> None:
    """Upsert the cards' new vectors; the table isn't synced, so no write lock or change position is needed."""
    statement = postgresql.insert(models.CardEmbedding).values(
        [
            {
                "card_id": card.card_id,
                "user_id": user_id,
                "embedding": embedding,
                "content_hash": content_hash(card.text),
            }
            for card, embedding in vectors
        ]
    )
    db.execute(
        statement.on_conflict_do_update(
            index_elements=[models.CardEmbedding.card_id],
            set_={
                "embedding": statement.excluded.embedding,
                "content_hash": statement.excluded.content_hash,
                "updated_at": sqlalchemy.func.now(),
            },
        )
    )


def _ranked_ids(
    db: sqlalchemy.orm.Session,
    *,
    card_query: CardQuery,
    embedded: _Embedded | None,
    uses_stored_vectors: bool,
    limit: int,
) -> list[uuid.UUID]:
    """The best `limit` cards: keyword and meaning candidates fused, or, with neither, the item's cards oldest first.

    The query's vector needs `embedded`; the like card's stored vector needs only `uses_stored_vectors` (a key was
    given), so it still counts when the embeddings call failed.
    """
    criteria = [models.Card.user_id == card_query.user_id, models.Card.deleted_at.is_(None)]
    if card_query.within is not None:
        criteria.append(card_query.within)
    like_card = db.get_one(models.Card, card_query.like_card_id) if card_query.like_card_id is not None else None
    if like_card is not None:
        criteria.append(models.Card.id != like_card.id)

    # A card to start from searches by its question's words and its own embedding, besides the query's.
    words = search.any_terms(f"{card_query.query} {like_card.question if like_card is not None else ''}")
    candidates = [
        embedded.query if embedded is not None else None,
        _stored_vector(db, card=like_card) if uses_stored_vectors else None,
    ]
    meaning_vectors = [candidate for candidate in candidates if candidate is not None]
    if not words and not meaning_vectors:
        statement = sqlalchemy.select(models.Card.id).where(*criteria).order_by(models.Card.created_at, models.Card.id)
        return list(db.scalars(statement.limit(limit)))

    ranked_lists = [_keyword_ids(db, criteria=criteria, words=words)] if words else []
    ranked_lists += [_meaning_ids(db, criteria=criteria, query_vector=meaning) for meaning in meaning_vectors]
    return _fused(ranked_lists)[:limit]


def _stored_vector(db: sqlalchemy.orm.Session, *, card: models.Card | None) -> list[float] | None:
    row = db.get(models.CardEmbedding, card.id) if card is not None else None
    return row.embedding if row is not None else None


def _keyword_ids(
    db: sqlalchemy.orm.Session, *, criteria: Sequence[sqlalchemy.ColumnElement[bool]], words: str
) -> list[uuid.UUID]:
    # A user has hundreds of cards, not millions: ranking them on the fly needs no index.
    document = sqlalchemy.func.to_tsvector("english", models.Card.question + " " + models.Card.answer)
    tsquery = sqlalchemy.func.websearch_to_tsquery("english", words)
    statement = (
        sqlalchemy.select(models.Card.id)
        .where(*criteria, document.op("@@")(tsquery))
        .order_by(sqlalchemy.func.ts_rank_cd(document, tsquery).desc(), models.Card.created_at, models.Card.id)
        .limit(search.KEYWORD_CANDIDATES)
    )
    return list(db.scalars(statement))


def _meaning_ids(
    db: sqlalchemy.orm.Session, *, criteria: Sequence[sqlalchemy.ColumnElement[bool]], query_vector: list[float]
) -> list[uuid.UUID]:
    column_type = vector.Vector(models.EMBEDDING_DIMENSIONS)
    target = sqlalchemy.cast(sqlalchemy.bindparam(None, query_vector, type_=column_type), column_type)
    distance = models.CardEmbedding.embedding.op("<=>", return_type=sqlalchemy.Float)(target)
    statement = (
        sqlalchemy.select(models.Card.id)
        .join(models.CardEmbedding, models.CardEmbedding.card_id == models.Card.id)
        .where(*criteria, distance <= CARD_MEANING_MAX_DISTANCE)
        .order_by(distance, models.Card.id)
        .limit(search.MEANING_CANDIDATES)
    )
    return list(db.scalars(statement))


def _fused(ranked_lists: Sequence[Sequence[uuid.UUID]]) -> list[uuid.UUID]:
    """Reciprocal rank fusion, as `archie_db.search` scores passages; ties keep the order first seen."""
    scores: dict[uuid.UUID, float] = {}
    for ranked in ranked_lists:
        for rank, card_id in enumerate(ranked, start=1):
            scores[card_id] = scores.get(card_id, 0.0) + 1 / (search.RRF_K + rank)
    return sorted(scores, key=lambda card_id: -scores[card_id])


def _found(db: sqlalchemy.orm.Session, *, card: models.Card) -> FoundCard:
    # The card's FSRS state (as the phone's scheduler last wrote it) is what Review treats as its review history.
    return FoundCard(
        id=card.id,
        question=card.question,
        answer=card.answer,
        origin_title=card_rows.origin_title(db, card=card),
        reviews=card.reps,
        last_reviewed=card.last_review_at.date() if card.last_review_at is not None else None,
    )
