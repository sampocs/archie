"""Remove the weekly news quiz: its cards and jobs, `cards.brief_id` and `cards.expires_at`.

Revision ID: 0021
Revises: 0020
Create Date: 2026-12-13
"""

from __future__ import annotations

import sqlalchemy
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0021"
down_revision: str | None = "0020"
branch_labels: str | None = None
depends_on: str | None = None

CHECK_NAME = "ck_cards_one_origin"


def upgrade() -> None:
    """Delete the quiz cards and jobs, narrow the origin check to four ids and drop the two columns."""
    # Reviews and card versions cascade; card_preferences.card_id and conversations.about_card_id are set null.
    op.execute("DELETE FROM cards WHERE kind = 'quiz'")
    op.execute("DELETE FROM jobs WHERE kind = 'news_quiz'")
    op.drop_constraint(CHECK_NAME, "cards", type_="check")
    op.create_check_constraint(
        CHECK_NAME, "cards", "num_nonnulls(source_id, topic_primer_id, take_id, conversation_id) = 1"
    )
    op.drop_column("cards", "brief_id")
    op.drop_column("cards", "expires_at")


def downgrade() -> None:
    """Re-add the columns and the five-origin check; the deleted quiz cards and jobs don't come back."""
    op.add_column(
        "cards",
        sqlalchemy.Column(
            "brief_id",
            postgresql.UUID(as_uuid=True),
            sqlalchemy.ForeignKey("briefs.id", ondelete="CASCADE"),
            nullable=True,
        ),
    )
    op.add_column("cards", sqlalchemy.Column("expires_at", sqlalchemy.DateTime(timezone=True), nullable=True))
    op.drop_constraint(CHECK_NAME, "cards", type_="check")
    op.create_check_constraint(
        CHECK_NAME, "cards", "num_nonnulls(source_id, topic_primer_id, brief_id, take_id, conversation_id) = 1"
    )
