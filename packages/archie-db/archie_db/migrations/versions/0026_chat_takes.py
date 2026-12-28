"""Takes from a chat's card set, and what a take's page shows beside its text.

A card set may propose takes next to its cards (`takes`, `kept_takes`). A take gains its counterpoint, the facts found
for and against it (with where the look-up stands) and the sources it came from.

Revision ID: 0026
Revises: 0025
Create Date: 2026-12-28
"""

from __future__ import annotations

import sqlalchemy
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0026"
down_revision: str | None = "0025"
branch_labels: str | None = None
depends_on: str | None = None

_EMPTY_LIST = sqlalchemy.text("'[]'::jsonb")


def upgrade() -> None:
    """Add the columns; existing sets propose no takes and existing takes start without facts."""
    op.add_column(
        "card_set_proposals", sqlalchemy.Column("takes", postgresql.JSONB(), server_default=_EMPTY_LIST, nullable=False)
    )
    op.add_column("card_set_proposals", sqlalchemy.Column("kept_takes", postgresql.JSONB(), nullable=True))

    op.add_column("takes", sqlalchemy.Column("counterpoint", sqlalchemy.Text(), nullable=True))
    op.add_column("takes", sqlalchemy.Column("facts", postgresql.JSONB(), server_default=_EMPTY_LIST, nullable=False))
    op.add_column("takes", sqlalchemy.Column("facts_status", sqlalchemy.String(16), nullable=True))
    op.add_column(
        "takes", sqlalchemy.Column("source_ids", postgresql.JSONB(), server_default=_EMPTY_LIST, nullable=False)
    )


def downgrade() -> None:
    """Drop the columns."""
    for column in ("source_ids", "facts_status", "facts", "counterpoint"):
        op.drop_column("takes", column)
    for column in ("kept_takes", "takes"):
        op.drop_column("card_set_proposals", column)
