"""Cards only after Done: retire the cards analyze and primer wrote ahead of time on sources not done yet.

Until now every article, post, episode and newsletter got cards when it was added, and they joined reviews once it
was marked done. Cards are now made in a chat once a source is done, so the ones written ahead of time on sources not
yet done are soft-deleted here (never-reviewed ones only), with a fresh change position so phones drop them. Notes,
books and chat items made their cards another way and are left alone, as are done sources.

Revision ID: 0024
Revises: 0023
Create Date: 2026-12-21
"""

from __future__ import annotations

from alembic import op

revision = "0024"
down_revision: str | None = "0023"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    """Soft-delete the never-reviewed pipeline cards (tied to a summary or primer version) of sources not done yet."""
    op.execute(
        """
        UPDATE cards
        SET deleted_at = now(), updated_at = now(), change_seq = nextval('change_seq')
        FROM sources
        WHERE cards.source_id = sources.id
          AND cards.deleted_at IS NULL
          AND cards.artifact_id IS NOT NULL
          AND sources.kind NOT IN ('note', 'book', 'chat')
          AND sources.state NOT IN ('consumed', 'reading')
          AND NOT EXISTS (SELECT 1 FROM reviews WHERE reviews.card_id = cards.id)
        """
    )


def downgrade() -> None:
    """Nothing to undo in the schema; the retired cards stay retired (they can be restored by hand from deleted_at)."""
