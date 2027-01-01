"""Call Archie's database account on real Postgres: enough to run a call, and nothing else."""

from __future__ import annotations

import uuid

import pytest
import sqlalchemy
import sqlalchemy.orm
from archie_db import briefs, models, read_role, search, session

pytestmark = pytest.mark.postgres

PASSWORD = "test-call-password"


def _engine(database_url: str) -> sqlalchemy.Engine:
    read_role.ensure_call_archie_role(database_url, password=PASSWORD)
    url = sqlalchemy.engine.make_url(session.normalize_url(database_url))
    reader = url.set(username=f"{url.database}{read_role.CALL_ARCHIE_ROLE_SUFFIX}", password=PASSWORD)
    return session.engine_for(reader.render_as_string(hide_password=False))


def test_it_can_read_what_a_call_needs(migrated_database_url: str) -> None:
    """The brief, the search passages and the owner's id, through the same code a call uses."""
    engine = _engine(migrated_database_url)
    with sqlalchemy.orm.Session(engine) as db:
        db.execute(sqlalchemy.select(models.User.id).where(models.User.email == "owner@example.com")).all()
        assert briefs.open_brief(db, user_id=1) is None
        assert search.search_chunks(db, user_id=1, query="anything", query_embedding=None, limit=5) == []
        text_of = sqlalchemy.select(models.SourceArtifact).where(models.SourceArtifact.source_id == uuid.uuid4())
        db.scalars(text_of).all()
    engine.dispose()


@pytest.mark.parametrize(
    "statement",
    [
        "SELECT * FROM users",
        "SELECT apple_sub FROM users",
        "SELECT id FROM cards",
        "SELECT key_hash FROM sessions",
        "DELETE FROM briefs",
        "UPDATE sources SET title = 'changed'",
    ],
)
def test_it_can_read_nothing_else_and_write_nothing(migrated_database_url: str, statement: str) -> None:
    """A voice service that mishears, or reads a hostile newsletter, still can't touch anything."""
    engine = _engine(migrated_database_url)
    with pytest.raises(sqlalchemy.exc.DBAPIError), engine.begin() as connection:
        connection.execute(sqlalchemy.text(statement))
    engine.dispose()
