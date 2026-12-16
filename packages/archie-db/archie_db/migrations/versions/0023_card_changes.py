"""Card changes through chat: the `card_change_proposals` table (several card edits, additions and removals on one
item, applied and undone as one).

Revision ID: 0023
Revises: 0022
Create Date: 2026-12-16
"""

from __future__ import annotations

import sqlalchemy
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0023"
down_revision: str | None = "0022"
branch_labels: str | None = None
depends_on: str | None = None

_TIMESTAMP = sqlalchemy.DateTime(timezone=True)


def upgrade() -> None:
    """Create `card_change_proposals`, dropped with its user, chat or answer."""
    op.create_table(
        "card_change_proposals",
        sqlalchemy.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sqlalchemy.Column(
            "user_id", sqlalchemy.BigInteger(), sqlalchemy.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
        ),
        sqlalchemy.Column(
            "conversation_id",
            postgresql.UUID(as_uuid=True),
            sqlalchemy.ForeignKey("conversations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sqlalchemy.Column(
            "message_id",
            postgresql.UUID(as_uuid=True),
            sqlalchemy.ForeignKey("messages.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sqlalchemy.Column("item_kind", sqlalchemy.String(16), nullable=False),
        sqlalchemy.Column("item_id", postgresql.UUID(as_uuid=True), nullable=False),
        sqlalchemy.Column("title", sqlalchemy.Text(), nullable=False),
        sqlalchemy.Column("description", sqlalchemy.Text(), nullable=False),
        sqlalchemy.Column("changes", postgresql.JSONB(), nullable=False),
        sqlalchemy.Column("status", sqlalchemy.String(16), nullable=False),
        sqlalchemy.Column("kept", postgresql.JSONB(), nullable=True),
        sqlalchemy.Column("applied", postgresql.JSONB(), nullable=True),
        sqlalchemy.Column("created_at", _TIMESTAMP, server_default=sqlalchemy.func.now(), nullable=False),
        sqlalchemy.Column("updated_at", _TIMESTAMP, server_default=sqlalchemy.func.now(), nullable=False),
        sqlalchemy.Column("change_seq", sqlalchemy.BigInteger(), nullable=False),
    )
    op.create_index("ix_card_change_proposals_user_id_change_seq", "card_change_proposals", ["user_id", "change_seq"])
    op.create_index("ix_card_change_proposals_conversation_id", "card_change_proposals", ["conversation_id"])


def downgrade() -> None:
    """Drop the table."""
    op.drop_table("card_change_proposals")
