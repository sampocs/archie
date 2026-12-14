"""Card embeddings for finding similar cards: `card_embeddings`, server only (never synced, so no change_seq).

Revision ID: 0022
Revises: 0021
Create Date: 2026-12-13
"""

from __future__ import annotations

import sqlalchemy
from alembic import op
from archie_db import vector
from sqlalchemy.dialects import postgresql

revision = "0022"
down_revision: str | None = "0021"
branch_labels: str | None = None
depends_on: str | None = None

_TIMESTAMP = sqlalchemy.DateTime(timezone=True)
_EMBEDDING_DIMENSIONS = 1536


def upgrade() -> None:
    """Create `card_embeddings`, keyed by card and dropped with it."""
    op.create_table(
        "card_embeddings",
        sqlalchemy.Column(
            "card_id",
            postgresql.UUID(as_uuid=True),
            sqlalchemy.ForeignKey("cards.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sqlalchemy.Column(
            "user_id", sqlalchemy.BigInteger(), sqlalchemy.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
        ),
        sqlalchemy.Column("embedding", vector.Vector(_EMBEDDING_DIMENSIONS), nullable=False),
        sqlalchemy.Column("content_hash", sqlalchemy.String(64), nullable=False),
        sqlalchemy.Column("updated_at", _TIMESTAMP, server_default=sqlalchemy.func.now(), nullable=False),
    )
    op.create_index("ix_card_embeddings_user_id", "card_embeddings", ["user_id"])


def downgrade() -> None:
    """Drop `card_embeddings`."""
    op.drop_table("card_embeddings")
