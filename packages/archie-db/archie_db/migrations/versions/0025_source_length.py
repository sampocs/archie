"""Sources' `word_count` and `duration_seconds`: how long the full text is, for the item page's reading times.

Filled for every source that already has text, with a fresh change position so phones pull them.

Revision ID: 0025
Revises: 0024
Create Date: 2026-12-28
"""

from __future__ import annotations

import sqlalchemy
from alembic import op

revision = "0025"
down_revision: str | None = "0024"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    """Add both columns and fill them from each source's current text."""
    op.add_column("sources", sqlalchemy.Column("word_count", sqlalchemy.Integer(), nullable=True))
    op.add_column("sources", sqlalchemy.Column("duration_seconds", sqlalchemy.Integer(), nullable=True))
    op.execute(
        r"""
        UPDATE sources
        SET word_count = (SELECT count(*) FROM regexp_matches(artifact.content ->> 'text', '\S+', 'g')),
            duration_seconds = coalesce(
                nullif((artifact.content -> 'episode' ->> 'duration_s')::integer, 0),
                round((artifact.content -> 'segments' -> -1 ->> 'start')::numeric)
            ),
            change_seq = nextval('change_seq')
        FROM source_artifacts AS artifact
        WHERE artifact.source_id = sources.id
          AND artifact.kind = 'text'
          AND artifact.is_current
        """
    )


def downgrade() -> None:
    """Drop both columns."""
    op.drop_column("sources", "duration_seconds")
    op.drop_column("sources", "word_count")
