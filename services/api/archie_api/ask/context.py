"""What a chat's model call is given besides the question: earlier messages, and the about item's details and boost."""

from __future__ import annotations

import datetime
import textwrap
import uuid
import zoneinfo
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import sqlalchemy
from archie_db import card_rows, models, pipeline, search, takes, versions
from sqlalchemy import orm

from archie_api.ask import card_change_tools, card_set_tools

HISTORY_MESSAGES = 20
ABOUT_PRIMER_CHARACTERS = 2000
LISTED_TAKES = 60
LISTED_TAKE_CHARACTERS = 300
_EDIT_STATUS_NOTES: dict[models.EditStatus, str] = {
    models.EditStatus.PROPOSED: "waiting for the owner to apply it",
    models.EditStatus.APPLIED: "the owner applied it",
    models.EditStatus.UNDONE: "the owner applied it, then undid it",
    models.EditStatus.DISCARDED: "the owner discarded it",
    models.EditStatus.STALE: "it went stale: the item changed before it was applied",
    models.EditStatus.SUPERSEDED: "replaced by a later proposal",
}
_REMOVAL_STATUS_NOTES: dict[models.EditStatus, str] = {
    models.EditStatus.PROPOSED: "waiting for the owner to remove it",
    models.EditStatus.APPLIED: "the owner removed it",
    models.EditStatus.UNDONE: "the owner removed it, then undid that",
    models.EditStatus.DISCARDED: "the owner discarded the proposal and kept the card",
    models.EditStatus.STALE: "it went stale: the card was already gone",
    models.EditStatus.SUPERSEDED: "replaced by a later proposal",
}
_CARD_SET_STATUS_NOTES: dict[models.CardSetStatus, str] = {
    models.CardSetStatus.PROPOSED: "waiting for the owner to save it",
    models.CardSetStatus.SAVED: "the owner saved it",
    models.CardSetStatus.REPLACED: "replaced by a later proposal",
    models.CardSetStatus.DISCARDED: "the owner discarded it",
}
_CARD_CHANGES_STATUS_NOTES: dict[models.CardChangesStatus, str] = {
    models.CardChangesStatus.PROPOSED: "waiting for the owner to apply it",
    models.CardChangesStatus.APPLIED: "the owner applied it",
    models.CardChangesStatus.UNDONE: "the owner applied it, then undid it",
    models.CardChangesStatus.DISCARDED: "the owner discarded it",
    models.CardChangesStatus.REPLACED: "replaced by a later proposal",
    models.CardChangesStatus.STALE: "it went stale: the item or a card changed before it was applied",
}
_CITED_ITEM_KEYS = (("source", "source_id"), ("topic_primer", "topic_primer_id"), ("take", "take_id"))
# A question's `segments` hold at most one segment, under this key: the Keep ticks it was sent with.
CARD_SET_CHOICE_KEY = "card_set_choice"
# The cards ticked in review's "All N cards" sheet, which a question asked from there carries in its own segment.
CARD_PICK_KEY = "card_pick"
# Marks a failed answer that wrote no text (but proposed something) so its turn isn't empty: the API rejects one.
CUT_OFF_ANSWER = "(This answer was cut off.)"
# Stands in for a complete answer that wrote no text (it only proposed something): the API rejects an empty turn.
NO_TEXT_ANSWER = "(Proposed with the tools.)"
APP_RECORD_TAG = "app_record"


@dataclass(frozen=True)
class HistoryMessage:
    """The parts of a stored message that history needs."""

    role: models.MessageRole
    text: str
    status: models.MessageStatus
    notes: tuple[str, ...] = ()
    # It proposed an edit, card changes or a card set: kept in history even if it failed, so a follow-up can build on
    # the proposal.
    proposed: bool = False


@dataclass(frozen=True)
class History:
    """Earlier turns for the model, and the notes under the last kept answer, which the new question carries."""

    turns: list[dict[str, Any]]
    trailing_notes: tuple[str, ...] = ()


@dataclass(frozen=True)
class CardSetChoice:
    """The Keep ticks a question was sent with: the open set's kept card and take indices (sorted), out of its
    `card_count` and `take_count`."""

    proposal_id: uuid.UUID
    kept: tuple[int, ...]
    card_count: int
    # None when the phone sent no take ticks (one from before a set had takes).
    kept_takes: tuple[int, ...] | None = None
    take_count: int = 0

    def to_segments(self) -> list[dict[str, Any]]:
        """The question's stored `segments`; the phone reads the ticks and counts for its "Kept 3 of 5" line."""
        choice: dict[str, Any] = {
            "proposal_id": str(self.proposal_id),
            "kept": list(self.kept),
            "card_count": self.card_count,
        }
        if self.kept_takes is not None:
            choice |= {"kept_takes": list(self.kept_takes), "take_count": self.take_count}
        return [{CARD_SET_CHOICE_KEY: choice}]


@dataclass(frozen=True)
class CardPick:
    """The cards a question asked from review's card sheet was about: every card the sheet showed, in its order, and
    the ones the owner ticked to change."""

    shown: tuple[uuid.UUID, ...]
    picked: tuple[uuid.UUID, ...]

    def to_segments(self) -> list[dict[str, Any]]:
        """The question's stored segment; the phone lists `shown`, ticking each `picked` card, above the question."""
        pick = {"shown": [str(card_id) for card_id in self.shown], "picked": [str(card_id) for card_id in self.picked]}
        return [{CARD_PICK_KEY: pick}]


def owner_zone(name: str | None) -> datetime.tzinfo:
    """The phone's IANA time zone, or UTC when it sent none or one this server doesn't know."""
    if not name:
        return datetime.UTC
    try:
        return zoneinfo.ZoneInfo(name)
    except (zoneinfo.ZoneInfoNotFoundError, ValueError, OSError):
        # Outside input: an unknown or malformed name (ValueError, e.g. a path; OSError, e.g. a bare directory
        # like "America") only costs the owner's days.
        return datetime.UTC


def history(db: orm.Session, *, conversation_id: uuid.UUID) -> History:
    """Earlier exchanges that finished, or failed after proposing an edit or card set, as API turns, oldest first.

    A question sent with Keep ticks opens with the line saying which cards the owner kept and dropped, as its turn did.
    Each answer's notes (the items it cited, the edits, card changes and card sets it proposed, with what became of
    each) open the
    next question's turn inside an `<app_record>` block, never the answer's own turn, so a follow-up like "and fix that
    card too" or "change card 2" can find its target without the model seeing itself write the notes. The last
    answer's notes come back as `trailing_notes`, for the question being asked now.
    """
    stored = db.scalars(
        sqlalchemy.select(models.Message)
        .where(models.Message.conversation_id == conversation_id)
        .order_by(models.Message.created_at, models.Message.id)
    ).all()
    proposals = db.scalars(
        sqlalchemy.select(models.EditProposal)
        .where(models.EditProposal.conversation_id == conversation_id)
        .order_by(models.EditProposal.created_at)
    ).all()
    card_sets = db.scalars(
        sqlalchemy.select(models.CardSetProposal)
        .where(models.CardSetProposal.conversation_id == conversation_id)
        .order_by(models.CardSetProposal.created_at)
    ).all()
    card_changes = db.scalars(
        sqlalchemy.select(models.CardChangeProposal)
        .where(models.CardChangeProposal.conversation_id == conversation_id)
        .order_by(models.CardChangeProposal.created_at)
    ).all()
    card_sets_by_id = {card_set.id: card_set for card_set in card_sets}
    pick_card_ids = {card_id for row in stored for card_id in _stored_pick_ids(row)}
    cards_by_id = (
        {card.id: card for card in db.scalars(sqlalchemy.select(models.Card).where(models.Card.id.in_(pick_card_ids)))}
        if pick_card_ids
        else {}
    )
    proposal_notes: dict[uuid.UUID, list[str]] = {}
    for proposal in proposals:
        proposal_notes.setdefault(proposal.message_id, []).append(proposal_note(proposal))
    for card_change in card_changes:
        proposal_notes.setdefault(card_change.message_id, []).append(card_changes_note(card_change))
    for card_set in card_sets:
        proposal_notes.setdefault(card_set.message_id, []).append(card_set_note(card_set))

    return history_messages(
        [
            HistoryMessage(
                role=models.MessageRole(row.role),
                text=_stored_question(row, card_sets_by_id=card_sets_by_id, cards_by_id=cards_by_id),
                status=models.MessageStatus(row.status),
                notes=(*citation_notes(row.segments), *proposal_notes.get(row.id, [])),
                proposed=row.id in proposal_notes,
            )
            for row in stored
        ]
    )


def citation_notes(segments: list[dict[str, Any]] | None) -> list[str]:
    """One `[cited: title — kind id]` line per library item an answer cited, in order, each once."""
    cited = [
        citation
        for segment in segments or []
        for citation in segment.get("citations", [])
        if citation.get("kind") == "library"
    ]
    tagged = (f"[cited: {citation['title']} — {tag}]" for citation in cited if (tag := _item_tag(citation)))
    return list(dict.fromkeys(tagged))


def proposal_note(proposal: models.EditProposal) -> str:
    """A `[edit proposed: …]` line: what the edit does, its target, and what the owner did with it; a card removal's
    `[card removal proposed: …]` line also quotes the card's question."""
    status = models.EditStatus(proposal.status)
    if proposal.target_kind == models.ProposalKind.CARD_REMOVAL:
        question = proposal.before[versions.QUESTION_KEY]
        return (
            f"[card removal proposed: {proposal.description} — card {proposal.target_id} (“{question}”) — "
            f"{_REMOVAL_STATUS_NOTES[status]}]"
        )
    note = _EDIT_STATUS_NOTES[status]
    return f"[edit proposed: {proposal.description} — {proposal.target_kind} {proposal.target_id} — {note}]"


def card_changes_note(proposal: models.CardChangeProposal) -> str:
    """A `[card changes proposed: …]` line with its item and what the owner did with it, then its rows by card number
    as the owner sees them (an edited or new card with its answer and detail lines, a removed card by its question), so
    the model can re-propose it with one change ("change card 3")."""
    status = models.CardChangesStatus(proposal.status)
    numbers = [_card_number(index, row) for index, row in enumerate(proposal.changes)]
    # Apply records the kept rows; when the owner unticked some, the model must know which ones happened.
    kept = proposal.kept or []
    kept_cards = _spoken_list([str(number) for number in sorted(numbers[index] for index in kept)]) if kept else ""
    partly = f" (cards {kept_cards} only)" if 0 < len(kept) < len(proposal.changes) else ""
    note = f"{_CARD_CHANGES_STATUS_NOTES[status]}{partly}"
    header = f"[card changes proposed: {proposal.description} — {proposal.item_kind} {proposal.item_id} — {note}]"
    rows = [_card_change_line(number, row) for number, row in zip(numbers, proposal.changes, strict=True)]
    return "\n".join([header, *rows])


def _card_number(index: int, row: dict[str, Any]) -> int:
    """The row's card number; a row stored before cards were numbered falls back to its place in the proposal."""
    number = row.get(card_change_tools.NUMBER_KEY)
    return number if isinstance(number, int) else index + 1


def _card_change_line(number: int, row: dict[str, Any]) -> str:
    """One row of a card-changes note, headed by its card number."""
    change = models.CardChange(row[card_change_tools.CHANGE_KEY])
    question = row[card_change_tools.QUESTION_KEY]
    if change == models.CardChange.REMOVED:
        return f"{number}. REMOVED card {row[card_change_tools.CARD_ID_KEY]} Q: {question}"

    label = (
        f"NEW ({row[card_change_tools.KIND_KEY]})"
        if change == models.CardChange.NEW
        else f"EDITED card {row[card_change_tools.CARD_ID_KEY]}"
    )
    return "\n".join(
        [
            f"{number}. {label} Q: {question}",
            f"   A: {row[card_change_tools.ANSWER_KEY]}",
            *(f"   - {line}" for line in row[card_change_tools.DETAIL_KEY]),
        ]
    )


def card_set_note(card_set: models.CardSetProposal) -> str:
    """A `[cards proposed: …]` line with what the owner did with it, then its numbered cards with their detail lines and
    its numbered takes, so the model can re-propose it with one change or bring back a replaced set's cards word for
    word. A saved set also says which cards and takes were kept when some weren't. An open, saved or
    discarded set also carries its cheat sheet (a note's set has none); a replaced one's is left out, as no longer
    in play.
    """
    status = models.CardSetStatus(card_set.status)
    note = f"[cards proposed: {card_set.title} — {_CARD_SET_STATUS_NOTES[status]}{_saved_part(card_set)}]"
    cards = [
        "\n".join(
            [
                f"{number}. ({card.kind.value}) Q: {card.question}",
                f"   A: {card.answer}",
                *(f"   - {line}" for line in card.detail),
            ]
        )
        for number, card in enumerate(card_set_tools.stored_cards(card_set), start=1)
    ]
    has_cheat_sheet = card_set.cheat_sheet and status != models.CardSetStatus.REPLACED
    cheat_sheet = ["<cheat_sheet>", card_set.cheat_sheet, "</cheat_sheet>"] if has_cheat_sheet else []
    takes_lines = [
        _proposed_take_line(number, take) for number, take in enumerate(card_set_tools.stored_takes(card_set), start=1)
    ]
    return "\n".join([note, *cheat_sheet, *cards, *takes_lines])


def _saved_part(card_set: models.CardSetProposal) -> str:
    """Which of a saved set's cards and takes the owner kept, or nothing when they kept all of them (or the set isn't
    saved)."""
    if card_set.kept is None:
        return ""
    kept_takes = card_set.kept_takes or []
    if len(card_set.kept) == len(card_set.cards) and len(kept_takes) == len(card_set.takes):
        return ""
    parts = [_numbered("card", card_set.kept)]
    if card_set.takes:
        parts.append(_numbered("take", kept_takes))
    return f", keeping {' and '.join(parts)}"


def _proposed_take_line(number: int, take: card_set_tools.TakeIn) -> str:
    """One proposed take of a card-set note: its claim, how it stood, its reasons and its counterpoint."""
    marks = [
        "ticked" if take.ticked else "a suggestion",
        *([f"adds to take id {take.adds_to_take_id}"] if take.adds_to_take_id is not None else []),
        *([f"flag: {take.flag}"] if take.flag else []),
    ]
    return "\n".join(
        [
            f"Take {number} ({', '.join(marks)}): {take.title}",
            *(f"   - {reason}" for reason in take.reasons),
            *([f"   Counterpoint: {take.counterpoint}"] if take.counterpoint else []),
        ]
    )


def question_content(
    text: str, *, choice_line: str | None, pick_lines: str | None = None, notes: Sequence[str] = ()
) -> str:
    """A question as the model reads it: the app's record of the answer before it (`notes`), the line about the owner's
    Keep ticks and the cards they picked in review, if any, then the owner's words."""
    lead = [line for line in (choice_line, pick_lines) if line]
    return _with_app_record("\n\n".join([*lead, text]), notes=notes)


def choice_line(
    *, kept: Sequence[int], card_set: models.CardSetProposal, kept_takes: Sequence[int] | None = None
) -> str:
    """The sentences the model reads before a question sent with Keep ticks, from the 0-based kept indices.

    For example: The owner kept cards 1 and 3 of the proposed set and dropped 2 (“…”). An unticked take isn't dropped:
    it is a suggestion the owner hasn't taken up.
    """
    lines = [_cards_choice(kept=kept, card_set=card_set)] if card_set.cards else []
    if card_set.takes and kept_takes is not None:
        lines.append(f"Of the proposed takes the owner has ticked {_numbered('take', kept_takes)}.")
    return " ".join(lines)


def _cards_choice(*, kept: Sequence[int], card_set: models.CardSetProposal) -> str:
    """The sentence of `choice_line` about the cards."""
    kept_numbers = [index + 1 for index in sorted(kept)]
    dropped = [
        f"{number} (“{card['question']}”)"
        for number, card in enumerate(card_set.cards, start=1)
        if number not in kept_numbers
    ]
    if not dropped:
        return "The owner kept every card of the proposed set."
    kept_part = _numbered("card", kept) if kept_numbers else "none of the cards"
    return f"The owner kept {kept_part} of the proposed set and dropped {_spoken_list(dropped)}."


def _numbered(noun: str, indices: Sequence[int]) -> str:
    """0-based indices as the owner counts them: `card 2`, `cards 1 and 3`, `no takes`."""
    if not indices:
        return f"no {noun}s"
    return f"{noun}{'' if len(indices) == 1 else 's'} {_spoken_list([str(index + 1) for index in sorted(indices)])}"


def pick_lines(*, pick: CardPick, cards_by_id: dict[uuid.UUID, models.Card]) -> str:
    """What the model reads before a question asked from review's card sheet: the cards the owner ticked to change and
    the ones they left, each with its id and question, so it can propose changes without searching for them."""
    picked = [cards_by_id[card_id] for card_id in pick.picked if card_id in cards_by_id]
    left = [cards_by_id[card_id] for card_id in pick.shown if card_id in cards_by_id and card_id not in pick.picked]
    item = _card_item_tag(picked[0]) if picked else None
    on_item = f" (all on {item})" if item else ""
    lines = [f"The owner asked this from review, with these cards ticked to change{on_item}:"]
    lines += [_pick_line(card) for card in picked]
    if left:
        lines.append("The item's other cards, left unticked (change them only if the owner asks):")
        lines += [_pick_line(card) for card in left]
    return "\n".join(lines)


def _pick_line(card: models.Card) -> str:
    gone = " (since removed)" if card.deleted_at is not None else ""
    return f"- card id {card.id}{gone}: {card.question}"


def stored_pick(segments: list[dict[str, Any]] | None) -> CardPick | None:
    """The cards stored on a question asked from review's card sheet, or None."""
    pick = next((segment[CARD_PICK_KEY] for segment in segments or [] if CARD_PICK_KEY in segment), None)
    if pick is None:
        return None
    return CardPick(
        shown=tuple(uuid.UUID(card_id) for card_id in pick["shown"]),
        picked=tuple(uuid.UUID(card_id) for card_id in pick["picked"]),
    )


def _stored_pick_ids(row: models.Message) -> tuple[uuid.UUID, ...]:
    pick = stored_pick(row.segments) if row.role == models.MessageRole.USER else None
    return pick.shown if pick is not None else ()


def stored_choice(segments: list[dict[str, Any]] | None) -> CardSetChoice | None:
    """The Keep ticks stored on a question, or None (an answer's segments, or a question sent without ticks)."""
    choice = next((segment[CARD_SET_CHOICE_KEY] for segment in segments or [] if CARD_SET_CHOICE_KEY in segment), None)
    if choice is None:
        return None
    kept_takes = choice.get("kept_takes")
    return CardSetChoice(
        proposal_id=uuid.UUID(choice["proposal_id"]),
        kept=tuple(choice["kept"]),
        card_count=choice["card_count"],
        kept_takes=tuple(kept_takes) if kept_takes is not None else None,
        take_count=choice.get("take_count", 0),
    )


def history_messages(rows: Sequence[HistoryMessage]) -> History:
    """Question-answer pairs as plain text (no citations), the last `HISTORY_MESSAGES` turns of them.

    A pair is kept when its answer finished, or when it failed after proposing an edit or a card set: the proposal is
    still open in the chat, so the next question may build on it. A failed answer that proposed nothing is dropped
    with its question, so the history always alternates and starts with a question. An answer's notes go in an
    `<app_record>` block at the start of the next kept question (even when that pair is trimmed off the front, so the
    block travels with the question it belongs to); the last kept answer's notes are the `trailing_notes`.
    """
    pairs: list[tuple[dict[str, Any], dict[str, Any]]] = []
    notes_above: tuple[str, ...] = ()
    for question, answer in zip(rows, rows[1:], strict=False):
        is_pair = question.role == models.MessageRole.USER and answer.role == models.MessageRole.ASSISTANT
        finished = answer.status == models.MessageStatus.COMPLETE and bool(answer.text.strip())
        if not is_pair or not (finished or answer.proposed):
            continue

        # The answer's turn holds only its own words, so the model never sees itself write a note.
        pairs.append(
            (
                {"role": "user", "content": _with_app_record(question.text, notes=notes_above)},
                {"role": "assistant", "content": _answer_content(answer)},
            )
        )
        notes_above = answer.notes

    turns = [turn for pair in pairs for turn in pair]
    return History(turns=turns[-HISTORY_MESSAGES:], trailing_notes=notes_above)


def about_text(db: orm.Session, *, conversation: models.Conversation) -> str | None:
    """The about item's title, summary and the owner's note, for the system prompt; None for a general chat."""
    if conversation.about_source_id is not None:
        return _source_text(db, source_id=conversation.about_source_id)
    if conversation.about_topic_primer_id is not None:
        primer = _current_primer(db, primer_id=conversation.about_topic_primer_id)
        if primer is None:
            return None
        topic = db.get_one(models.Topic, primer.topic_id)
        markdown = primer.content["markdown"][:ABOUT_PRIMER_CHARACTERS]
        return f"Topic primer: {topic.name} (topic primer id {primer.id})\n\n{markdown}"
    if conversation.about_take_id is not None:
        take = db.get_one(models.Take, conversation.about_take_id)
        version = takes.current_version(db, take=take)
        body = (version.body or version.raw_body) if version is not None else ""
        return f"The owner's own take: {take.title} (take id {take.id})\n\n{body}"
    if conversation.about_card_id is not None:
        return _card_text(db, card_id=conversation.about_card_id)
    return None


def takes_text(db: orm.Session, *, user_id: int) -> str | None:
    """The takes the owner holds with their reasons, last changed first, so a proposed take can add what one lacks
    instead of repeating it; None when they have none."""
    held = takes.live_takes(db, user_id=user_id, limit=LISTED_TAKES)
    bodies = takes.current_bodies(db, held=held)
    return "\n".join(_held_take_line(take, body=bodies.get(take.id, "")) for take in held) or None


def _held_take_line(take: models.Take, *, body: str) -> str:
    """A take on one line; a long one is cut, since only enough to tell what's new is needed."""
    reasons = textwrap.shorten(body, width=LISTED_TAKE_CHARACTERS, placeholder=" …")
    return f"- {take.title} (take id {take.id}). Their reasons: {reasons}"


def boost(db: orm.Session, *, conversation: models.Conversation) -> search.ItemRef | None:
    """The item whose passages rank first; a topic primer is boosted as its topic's current version."""
    if conversation.about_source_id is not None:
        return search.ItemRef(kind=models.SearchItemKind.SOURCE, id=conversation.about_source_id)
    if conversation.about_take_id is not None:
        return search.ItemRef(kind=models.SearchItemKind.TAKE, id=conversation.about_take_id)
    if conversation.about_topic_primer_id is not None:
        primer = _current_primer(db, primer_id=conversation.about_topic_primer_id)
        return search.ItemRef(kind=models.SearchItemKind.TOPIC_PRIMER, id=primer.id) if primer else None
    if conversation.about_card_id is not None:
        return _card_origin_boost(db, card_id=conversation.about_card_id)
    return None


def card_source_title(db: orm.Session, *, conversation: models.Conversation) -> str | None:
    """The title of the library item the chat is about, whose own cards a card set in it makes; None when the chat
    isn't about one. A chat item doesn't count: a set made in a chat about it becomes a new chat item."""
    if conversation.about_source_id is None:
        return None
    source = db.get_one(models.Source, conversation.about_source_id)
    return None if source.kind == models.SourceKind.CHAT else (source.title or source.url)


def _card_origin_boost(db: orm.Session, *, card_id: uuid.UUID) -> search.ItemRef | None:
    """The source, take or topic primer a card came from; None for any other origin or a dropped card."""
    card = db.get(models.Card, card_id)
    if card is None or card.deleted_at is not None:
        return None
    if card.source_id is not None:
        return search.ItemRef(kind=models.SearchItemKind.SOURCE, id=card.source_id)
    if card.take_id is not None:
        return search.ItemRef(kind=models.SearchItemKind.TAKE, id=card.take_id)
    if card.topic_primer_id is not None:
        primer = _current_primer(db, primer_id=card.topic_primer_id)
        return search.ItemRef(kind=models.SearchItemKind.TOPIC_PRIMER, id=primer.id) if primer else None
    return None


def _card_text(db: orm.Session, *, card_id: uuid.UUID) -> str | None:
    """A review card's question, answer and detail lines, where it came from, and what the owner is here to do."""
    card = db.get(models.Card, card_id)
    if card is None:
        return None
    if card.deleted_at is not None:
        return f"A review card (card id {card.id}) that the owner has since removed. Its question was: {card.question}"
    lines = [f"A review card (card id {card.id})", f"Question: {card.question}", f"Answer: {card.answer}"]
    lines += [f"- {line}" for line in card.detail.splitlines() if line.strip()]
    origin = card_rows.origin_title(db, card=card)
    item = _card_item_tag(card)
    if origin is not None:
        lines.append(f"It came from: {origin} ({item})" if item else f"It came from: {origin}")
    lines.append(
        "The owner is here to change or understand this card. To change it, read it with read_item and then "
        "propose_card_edit; you already have its id, so there is no need for find_cards to find it. To check whether "
        "the owner already has a card like it, call find_cards with like_card_id set to its id. To split it, merge it "
        "with another card or add cards beside it, call propose_card_changes on the item it came from."
    )
    return "\n".join(lines)


def _card_item_tag(card: models.Card) -> str | None:
    """The item a card came from as `<kind> id <id>`, as propose_card_changes names it; None for a chat's card."""
    if card.source_id is not None:
        return f"source id {card.source_id}"
    if card.take_id is not None:
        return f"take id {card.take_id}"
    if card.topic_primer_id is not None:
        return f"topic_primer id {card.topic_primer_id}"
    return None


def _current_primer(db: orm.Session, *, primer_id: uuid.UUID) -> models.TopicPrimer | None:
    """The current version of the topic primer `primer_id` is a version of (the chat may predate a rewrite)."""
    started_with = db.get(models.TopicPrimer, primer_id)
    if started_with is None:
        return None
    return db.scalars(
        sqlalchemy.select(models.TopicPrimer).where(
            models.TopicPrimer.topic_id == started_with.topic_id, models.TopicPrimer.is_current
        )
    ).one_or_none()


def _source_text(db: orm.Session, *, source_id: uuid.UUID) -> str:
    source = db.get_one(models.Source, source_id)
    lines = [
        f"{source.kind.capitalize()}: {source.title or source.url}",
        f"Source id: {source.id} (its summary and primer are editable)",
    ]
    summary = pipeline.current_artifact(db, source_id=source.id, kind=models.ArtifactKind.SUMMARY)
    if summary is not None:
        content = summary.content["summary"]
        lines.append(f"Gist: {content['gist']}")
        lines += [f"- {item['idea']}" for item in content.get("key_ideas", [])]
        lines += [f"- {item['fact']}" for item in content.get("numbers", [])]
    if source.note:
        lines.append(f"The owner's note: {source.note}")
    lines += _source_cards_lines(db, source_id=source.id)
    return "\n".join(lines)


def _source_cards_lines(db: orm.Session, *, source_id: uuid.UUID) -> list[str]:
    """The item's live review cards with their ids, so a request to change them needs no find_cards; none, nothing."""
    cards = db.scalars(
        sqlalchemy.select(models.Card)
        .where(models.Card.source_id == source_id, models.Card.deleted_at.is_(None))
        .order_by(models.Card.created_at, models.Card.id)
    ).all()
    if not cards:
        return []
    # Numbered as the owner's Edit cards list shows them, so "card 3" means the same card to both.
    lines = [
        "Its review cards, numbered as the owner sees them (change several at once with propose_card_changes on "
        "this source):"
    ]
    lines += [f"{number}. (card id {card.id}) {card.question} → {card.answer}" for number, card in enumerate(cards, 1)]
    return lines


def _stored_question(
    row: models.Message,
    *,
    card_sets_by_id: dict[uuid.UUID, models.CardSetProposal],
    cards_by_id: dict[uuid.UUID, models.Card],
) -> str:
    """A question's text as its turn read it (with its Keep-ticks and picked-cards lines); any other message's text as
    stored."""
    if row.role != models.MessageRole.USER:
        return row.text

    choice = stored_choice(row.segments)
    card_set = card_sets_by_id.get(choice.proposal_id) if choice is not None else None
    line = (
        choice_line(kept=choice.kept, card_set=card_set, kept_takes=choice.kept_takes)
        if choice is not None and card_set is not None
        else None
    )
    pick = stored_pick(row.segments)
    picked = pick_lines(pick=pick, cards_by_id=cards_by_id) if pick is not None else None
    if line is None and picked is None:
        return row.text
    return question_content(row.text, choice_line=line, pick_lines=picked)


def _answer_content(answer: HistoryMessage) -> str:
    """An answer's own text; a blank one reads as cut off (failed) or as a placeholder (it only proposed something)."""
    if answer.text.strip():
        return answer.text
    return CUT_OFF_ANSWER if answer.status == models.MessageStatus.FAILED else NO_TEXT_ANSWER


def _with_app_record(content: str, *, notes: Sequence[str]) -> str:
    """`content` under a block of the notes the app wrote about the answer before it; unchanged without notes."""
    if not notes:
        return content
    record = "\n\n".join(notes)
    return f"<{APP_RECORD_TAG}>\n{record}\n</{APP_RECORD_TAG}>\n\n{content}"


def _spoken_list(items: Sequence[str]) -> str:
    """Items joined as spoken: `1`, `1 and 3`, `1, 3 and 5`."""
    return items[0] if len(items) == 1 else f"{', '.join(items[:-1])} and {items[-1]}"


def _item_tag(citation: dict[str, Any]) -> str | None:
    return next((f"{kind} {citation[key]}" for kind, key in _CITED_ITEM_KEYS if citation.get(key)), None)
