"""What a call reads from Archie: the open brief, its newsletters and the library's passages. Nothing here writes."""

import dataclasses
import logging
import uuid
from typing import Any

import httpx
import sqlalchemy
import sqlalchemy.orm
from archie_db import briefs, models, pipeline, search, session

logger = logging.getLogger(__name__)

# The model and vector size Archie indexes passages with.
_EMBEDDING_MODEL = "text-embedding-3-small"
_EMBEDDINGS_URL = "https://api.openai.com/v1/embeddings"
# Three newsletters of this size is still a quick prompt to answer from.
_SOURCE_CHARACTERS = 6000
_MAX_SOURCES = 3
_PASSAGES = 5
_PASSAGE_CHARACTERS = 900
# A call must never hang on the database.
_CONNECT_ARGS = {"connect_timeout": 3, "options": "-c statement_timeout=6000"}


@dataclasses.dataclass(frozen=True)
class Story:
    """One of the brief's stories."""

    headline: str
    body: str
    why: str
    detail: str
    source_ids: tuple[str, ...]


@dataclasses.dataclass(frozen=True)
class SourceText:
    """One newsletter behind a story."""

    sender: str
    title: str
    text: str


@dataclasses.dataclass(frozen=True)
class Passage:
    """One passage of the library that matched a search."""

    title: str
    saved_on: str
    text: str


class Library:
    """One call's read-only view of the owner's Archie."""

    def __init__(self, *, database_url: str, owner_emails: str, openai_key: str) -> None:
        """Connect lazily, on the first read."""
        self._engine = sqlalchemy.create_engine(
            session.normalize_url(database_url), pool_pre_ping=True, connect_args=_CONNECT_ARGS
        )
        self._owner_emails = [email.strip().lower() for email in owner_emails.split(",") if email.strip()]
        self._openai_key = openai_key
        self._user_id: int | None = None

    def stories(self) -> list[Story]:
        """The open brief's stories, most important first; none when there is no open brief."""
        with sqlalchemy.orm.Session(self._engine) as db:
            brief = briefs.open_brief(db, user_id=self._owner(db))
            if brief is None or brief.content is None:
                return []
            return ranked(brief.content)

    def source_texts(self, source_ids: tuple[str, ...]) -> list[SourceText]:
        """The text of the newsletters behind a story."""
        ids = [uuid.UUID(source_id) for source_id in source_ids]
        with sqlalchemy.orm.Session(self._engine) as db:
            user_id = self._owner(db)
            sources = db.scalars(
                sqlalchemy.select(models.Source).where(
                    models.Source.id.in_(ids), models.Source.user_id == user_id, models.Source.deleted_at.is_(None)
                )
            )
            return [_source_text(db, source) for source in list(sources)[:_MAX_SOURCES]]

    def search(self, query: str) -> list[Passage]:
        """The library passages that best match `query`."""
        embedding = self._embed(query)
        with sqlalchemy.orm.Session(self._engine) as db:
            hits = search.search_chunks(
                db,
                user_id=self._owner(db),
                query=query,
                query_embedding=embedding,
                limit=_PASSAGES,
                match_any=True,
            )
        return [
            Passage(title=hit.title, saved_on=hit.saved_at.date().isoformat(), text=hit.text[:_PASSAGE_CHARACTERS])
            for hit in hits
        ]

    def close(self) -> None:
        """Drop the connections."""
        self._engine.dispose()

    def _owner(self, db: sqlalchemy.orm.Session) -> int:
        if self._user_id is None:
            # Only the id: the account may not read the rest of the row.
            query = sqlalchemy.select(models.User.id).where(
                sqlalchemy.func.lower(models.User.email).in_(self._owner_emails)
            )
            self._user_id = db.scalars(query.order_by(models.User.id)).first()
        if self._user_id is None:
            raise LookupError("no account matches OWNER_EMAILS")
        return self._user_id

    def _embed(self, query: str) -> list[float] | None:
        """The query's vector for meaning search. Without one, the search still matches words.

        Archie's own helper also records what the call cost, which this account can't write.
        """
        if not self._openai_key:
            return None
        try:
            response = httpx.post(
                _EMBEDDINGS_URL,
                headers={"Authorization": f"Bearer {self._openai_key}"},
                json={"model": _EMBEDDING_MODEL, "input": [query]},
                timeout=3,
            )
            response.raise_for_status()
            embedding = response.json()["data"][0]["embedding"]
        except (httpx.HTTPError, KeyError, IndexError, ValueError):
            logger.warning("could not embed a search, matching words only")
            return None
        return embedding


def ranked(content: dict[str, Any]) -> list[Story]:
    """A brief's `content` as one list, most important first. Ties keep the brief's order."""
    stories = [story for domain in content.get("domains", []) for story in domain["stories"]]
    stories.sort(key=lambda story: -story["importance"])
    return [
        Story(
            headline=story["headline"],
            body=story["body"],
            why=story["why"],
            detail=story["detail"],
            source_ids=tuple(story["source_ids"]),
        )
        for story in stories
    ]


def _source_text(db: sqlalchemy.orm.Session, source: models.Source) -> SourceText:
    artifact = pipeline.current_artifact(db, source_id=source.id, kind=models.ArtifactKind.TEXT)
    text = artifact.content[pipeline.TEXT_KEY] if artifact else ""
    return SourceText(sender=source.sender or "", title=source.title or "", text=text[:_SOURCE_CHARACTERS])
