"""Analyze and primer end to end: real jobs in a real Postgres, Anthropic replayed from recorded real responses.

Re-record with `uv run pytest services/worker/tests/test_analyze_primer_e2e.py --record-mode=once -m postgres`
after deleting a cassette (about a dollar-cent each; needs ANTHROPIC_API_KEY in the repo root .env).
- `analyze_greatwork` / `primer_greatwork`: Paul Graham's "How to Do Great Work" (an educational essay).
- `analyze_banter`: a sports-banter transcript, which the model should call entertainment.
- `analyze_unauthorized`: a real 401, recorded by sending a wrong key.
- `primer_refusal`: the one hand-edited cassette, see the comment at its top.
"""

from __future__ import annotations

import contextlib
import json
import pathlib
import uuid
from collections.abc import Callable, Iterator

import pytest
import sqlalchemy
import sqlalchemy.orm
from archie_db import card_rows, changes, jobs, models, pipeline, session, versions
from archie_llm import llm
from archie_shared import config
from archie_shared.domains import Domain
from archie_testing import recording
from archie_worker import errors, handlers, loop, prompts

pytestmark = pytest.mark.postgres

Replay = Callable[[str], contextlib.AbstractContextManager[object]]

TESTS_DIR = pathlib.Path(__file__).parent
CASSETTE_DIR = TESTS_DIR / "cassettes"
GREATWORK_TEXT = (TESTS_DIR / "fixtures" / "greatwork.txt").read_text()
BANTER_TEXT = (TESTS_DIR / "fixtures" / "sports_banter.txt").read_text()
GREATWORK_URL = "https://www.paulgraham.com/greatwork.html"
GREATWORK_TITLE = "How to Do Great Work"
INVALID_API_KEY = "sk-ant-invalid"

CARE_NOTE = "how incentives shape what people work on"
DROP_QUESTION = "What year did Paul Graham write this essay?"


@pytest.fixture(autouse=True)
def recording_api_key(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    """The real key while recording, a placeholder on replay."""
    recording.use_recording_api_key(request, monkeypatch)


@pytest.fixture
def no_embed_jobs(monkeypatch: pytest.MonkeyPatch) -> None:
    """Analyze and primer queue `embed`; chained tests drop it so it does not take the next loop turn."""
    monkeypatch.setattr(jobs, "enqueue_embed", lambda db, **kwargs: None)


@pytest.fixture
def engine(migrated_database_url: str) -> Iterator[sqlalchemy.Engine]:
    """An engine on the migrated test database."""
    database_engine = session.engine_for(migrated_database_url)
    yield database_engine
    database_engine.dispose()


@pytest.fixture
def replay(request: pytest.FixtureRequest) -> Replay:
    """Returns `use_cassette(name)`: the recorded Anthropic HTTP for one test, replayable any number of times."""
    recorder = recording.vcr_for(request, cassette_dir=CASSETTE_DIR)
    return lambda name: recorder.use_cassette(f"{name}.yaml", allow_playback_repeats=True)


def test_analyze_writes_a_summary_and_no_cards(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """An educational essay gets a summary naming a known domain and a costed Haiku call, but no cards: those are made
    in a chat once the source is done (the recording still carries the cards an older prompt asked for)."""
    source_id = _add_source(engine, text=GREATWORK_TEXT)
    _enqueue(engine, source_id, models.JobKind.ANALYZE)

    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    [summary] = _artifacts(engine, source_id, models.ArtifactKind.SUMMARY)
    assert summary.is_current
    assert summary.version == 1
    assert summary.model == llm.HAIKU
    assert summary.prompt_version == prompts.ANALYZE_PROMPT_VERSION
    assert summary.content["summary"]["gist"].strip()
    assert summary.content["domain"] in prompts.DOMAINS
    assert summary.content["is_educational"] is True
    # The essay has no timestamps, so the model must not invent them.
    assert all(idea["timestamp"] is None for idea in summary.content["summary"]["key_ideas"])

    assert _cards(engine, source_id) == []
    assert _only_job(engine).status == models.JobStatus.DONE.value
    _assert_embed_queued(engine, source_id)
    assert [(call.step, call.model) for call in _llm_calls(engine)] == [(models.JobKind.ANALYZE.value, llm.HAIKU)]
    assert _source(engine, source_id).processing == models.ProcessingStatus.PROCESSING.value


@pytest.mark.usefixtures("no_embed_jobs")
def test_newsletter_analyze_writes_a_summary_but_no_cards(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """A newsletter gets a summary only: no cards, no primer, ready."""
    source_id = _add_source(engine, text=GREATWORK_TEXT, kind=models.SourceKind.NEWSLETTER)
    _enqueue(engine, source_id, models.JobKind.ANALYZE)

    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    [summary] = _artifacts(engine, source_id, models.ArtifactKind.SUMMARY)
    assert summary.content["is_educational"] is True
    assert _cards(engine, source_id) == []
    assert _artifacts(engine, source_id, models.ArtifactKind.PRIMER) == []
    assert _source(engine, source_id).processing == models.ProcessingStatus.READY.value
    # A ready inbox newsletter is one the brief now covers.
    assert [job.kind for job in _jobs(engine)] == [models.JobKind.ANALYZE.value, models.JobKind.UPDATE_BRIEF.value]


@pytest.mark.usefixtures("no_embed_jobs")
def test_analyze_and_primer_together_make_the_source_ready(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """The primer is stored as markdown from Sonnet, and the second of the two steps flips the source to ready."""
    source_id = _add_source(engine, text=GREATWORK_TEXT)
    _enqueue(engine, source_id, models.JobKind.ANALYZE, models.JobKind.PRIMER)

    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)
    assert _source(engine, source_id).processing == models.ProcessingStatus.PROCESSING.value
    seq_before_ready = _source(engine, source_id).change_seq

    with replay("primer_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    [primer] = _artifacts(engine, source_id, models.ArtifactKind.PRIMER)
    assert primer.is_current
    assert primer.model == llm.SONNET
    assert primer.prompt_version == prompts.PRIMER_PROMPT_VERSION == "primer-v4"
    assert primer.content["markdown"].strip().startswith("#")
    assert "<foundation_cards>" not in primer.content["markdown"]

    source = _source(engine, source_id)
    assert source.processing == models.ProcessingStatus.READY.value
    assert source.change_seq > seq_before_ready
    assert {job.status for job in _jobs(engine)} == {models.JobStatus.DONE.value}
    assert [call.step for call in _llm_calls(engine)] == [models.JobKind.ANALYZE.value, models.JobKind.PRIMER.value]


@pytest.mark.usefixtures("no_embed_jobs")
def test_a_requested_newsletter_primer_returns_the_newsletter_to_ready(
    engine: sqlalchemy.Engine, replay: Replay
) -> None:
    """A summarized newsletter is processing while its requested primer is written, and ready once it lands."""
    source_id = _add_source(engine, text=GREATWORK_TEXT, kind=models.SourceKind.NEWSLETTER)
    _enqueue(engine, source_id, models.JobKind.ANALYZE, models.JobKind.PRIMER)
    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)
    with sqlalchemy.orm.Session(engine) as db:
        source = db.get_one(models.Source, source_id)
        pipeline.set_processing(db, source=source, status=models.ProcessingStatus.PROCESSING)
        db.commit()

    with replay("primer_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    [primer] = _artifacts(engine, source_id, models.ArtifactKind.PRIMER)
    assert primer.is_current
    assert _source(engine, source_id).processing == models.ProcessingStatus.READY.value


@pytest.mark.usefixtures("no_embed_jobs")
def test_a_newsletter_stays_processing_while_its_primer_is_queued_behind_analyze(
    engine: sqlalchemy.Engine, replay: Replay
) -> None:
    """Analyze alone must not return a newsletter to ready while its primer job waits; the primer does."""
    source_id = _add_source(engine, text=GREATWORK_TEXT, kind=models.SourceKind.NEWSLETTER)
    with sqlalchemy.orm.Session(engine) as db:
        source = db.get_one(models.Source, source_id)
        pipeline.set_processing(db, source=source, status=models.ProcessingStatus.PROCESSING)
        db.commit()
    _enqueue(engine, source_id, models.JobKind.ANALYZE, models.JobKind.PRIMER)

    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)
    assert _source(engine, source_id).processing == models.ProcessingStatus.PROCESSING.value

    with replay("primer_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)
    assert _source(engine, source_id).processing == models.ProcessingStatus.READY.value


@pytest.mark.usefixtures("no_embed_jobs")
def test_analyze_queues_filing_for_a_user_who_has_chosen_topics(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """A never-filed source of a user with topics gets a `file_topic` job after its analyze."""
    source_id = _add_source(engine, text=GREATWORK_TEXT)
    _choose_topics(engine, source_id)
    _enqueue(engine, source_id, models.JobKind.ANALYZE)

    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    [analyze, filing] = _jobs(engine)
    assert (analyze.kind, analyze.status) == (models.JobKind.ANALYZE.value, models.JobStatus.DONE.value)
    assert (filing.kind, filing.status) == (models.JobKind.FILE_TOPIC.value, models.JobStatus.QUEUED.value)
    assert filing.payload == {pipeline.SOURCE_ID_KEY: str(source_id)}


@pytest.mark.usefixtures("no_embed_jobs")
def test_a_new_newsletter_is_filed_before_its_brief_is_rewritten(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """`file_topic` is queued ahead of `update_brief`, so the brief knows whether the newsletter is news or an essay."""
    source_id = _add_source(engine, text=GREATWORK_TEXT, kind=models.SourceKind.NEWSLETTER)
    _choose_topics(engine, source_id)
    _enqueue(engine, source_id, models.JobKind.ANALYZE)

    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    assert [job.kind for job in _jobs(engine)] == [
        models.JobKind.ANALYZE.value,
        models.JobKind.FILE_TOPIC.value,
        models.JobKind.UPDATE_BRIEF.value,
    ]


@pytest.mark.usefixtures("no_embed_jobs")
def test_reanalyzing_a_filed_source_does_not_refile_it(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """A source that already has a domain keeps its filing: no `file_topic` job is queued."""
    source_id = _add_source(engine, text=GREATWORK_TEXT)
    _choose_topics(engine, source_id, filed_domain=Domain.STARTUPS)
    _enqueue(engine, source_id, models.JobKind.ANALYZE)

    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    assert [job.kind for job in _jobs(engine)] == [models.JobKind.ANALYZE.value]
    assert _source(engine, source_id).domain == Domain.STARTUPS.value


def test_entertainment_gets_a_summary_but_no_cards(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """Banter is summarized and marked not educational; no card is inserted."""
    source_id = _add_source(engine, text=BANTER_TEXT, kind=models.SourceKind.PODCAST, title="Sunday Reaction Show")
    _enqueue(engine, source_id, models.JobKind.ANALYZE)

    with replay("analyze_banter"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    [summary] = _artifacts(engine, source_id, models.ArtifactKind.SUMMARY)
    assert summary.content["is_educational"] is False
    assert summary.content["summary"]["gist"].strip()
    assert _cards(engine, source_id) == []


@pytest.mark.usefixtures("no_embed_jobs")
def test_rewriting_the_summary_and_primer_leaves_the_sources_cards_alone(
    engine: sqlalchemy.Engine, replay: Replay
) -> None:
    """A second analyze and primer add versions (v1 kept, no longer current) and touch none of the source's cards."""
    source_id = _add_source(engine, text=GREATWORK_TEXT)
    _enqueue(engine, source_id, models.JobKind.ANALYZE, models.JobKind.PRIMER)
    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)
    with replay("primer_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)
    card_seq = _add_chat_card(engine, source_id)

    _enqueue(engine, source_id, models.JobKind.ANALYZE, models.JobKind.PRIMER)
    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)
    with replay("primer_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    for kind in (models.ArtifactKind.SUMMARY, models.ArtifactKind.PRIMER):
        first, second = _artifacts(engine, source_id, kind)
        assert (first.version, first.is_current, second.version, second.is_current) == (1, False, 2, True)
    [card] = _cards(engine, source_id)
    assert (card.deleted_at, card.change_seq) == (None, card_seq)


def test_a_user_without_the_owners_keys_fails_at_once_without_a_model_call(engine: sqlalchemy.Engine) -> None:
    """A non-whitelisted user's job is failed after one attempt, the source shows why, and nothing is billed."""
    source_id = _add_source(engine, text=GREATWORK_TEXT, is_whitelisted=False)
    _enqueue(engine, source_id, models.JobKind.ANALYZE)

    # No cassette: a request would raise, since recorded mode "none" refuses the network.
    loop.run_one(engine, handlers=handlers.HANDLERS)

    job = _only_job(engine)
    assert (job.attempts, job.status, job.last_error) == (
        1,
        models.JobStatus.FAILED.value,
        errors.FailureReason.NEEDS_API_KEY,
    )
    source = _source(engine, source_id)
    assert source.processing == models.ProcessingStatus.FAILED.value
    assert source.processing_error == errors.FailureReason.NEEDS_API_KEY
    assert _llm_calls(engine) == []
    assert _artifacts(engine, source_id, models.ArtifactKind.SUMMARY) == []


def test_an_api_error_is_retried_and_writes_nothing(
    engine: sqlalchemy.Engine, replay: Replay, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A recorded 401 re-queues the job with its error kept; no artifact, card or cost row appears."""
    source_id = _add_source(engine, text=GREATWORK_TEXT)
    _enqueue(engine, source_id, models.JobKind.ANALYZE)
    # Set after the autouse fixture so recording sends a wrong key while replay is unaffected.
    monkeypatch.setenv(config.ANTHROPIC_API_KEY_ENV, INVALID_API_KEY)

    with replay("analyze_unauthorized"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    job = _only_job(engine)
    assert (job.attempts, job.status) == (1, models.JobStatus.QUEUED.value)
    assert job.last_error is not None
    assert "401" in job.last_error or "authentication" in job.last_error.lower()
    assert _artifacts(engine, source_id, models.ArtifactKind.SUMMARY) == []
    assert _cards(engine, source_id) == []
    assert _llm_calls(engine) == []
    assert _source(engine, source_id).processing == models.ProcessingStatus.PROCESSING.value


def test_a_refused_primer_falls_back_to_opus(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """Sonnet stops on a refusal, so Opus writes the primer; both calls are costed, the first as a refusal."""
    source_id = _add_source(engine, text=GREATWORK_TEXT)
    _enqueue(engine, source_id, models.JobKind.PRIMER)

    with replay("primer_refusal"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    [primer] = _artifacts(engine, source_id, models.ArtifactKind.PRIMER)
    assert primer.model == llm.OPUS
    assert primer.content["markdown"].strip()
    assert [(call.model, call.stop_reason) for call in _llm_calls(engine)] == [
        (llm.SONNET, "refusal"),
        (llm.OPUS, "end_turn"),
    ]
    assert _only_job(engine).status == models.JobStatus.DONE.value


@pytest.mark.parametrize("step", [models.JobKind.ANALYZE, models.JobKind.PRIMER])
def test_a_source_deleted_before_the_step_runs_is_left_alone(engine: sqlalchemy.Engine, step: models.JobKind) -> None:
    """No model call and no write for a tombstone; the job still completes."""
    source_id = _add_source(engine, text=GREATWORK_TEXT)
    _enqueue(engine, source_id, step)
    _delete_source(engine, source_id)
    seq_before = _source(engine, source_id).change_seq

    loop.run_one(engine, handlers=handlers.HANDLERS)

    assert _source(engine, source_id).change_seq == seq_before
    assert _artifacts(engine, source_id, models.ArtifactKind.SUMMARY) == []
    assert _artifacts(engine, source_id, models.ArtifactKind.PRIMER) == []
    assert _llm_calls(engine) == []
    assert _only_job(engine).status == models.JobStatus.DONE.value


def test_a_source_deleted_during_the_model_call_gets_nothing_written(
    engine: sqlalchemy.Engine, replay: Replay, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The user deleting mid-call wins: the spend is recorded but no artifact or card is written."""
    source_id = _add_source(engine, text=GREATWORK_TEXT)
    _enqueue(engine, source_id, models.JobKind.ANALYZE)
    real_complete = llm.complete

    def complete_then_delete(*args: object, **kwargs: object) -> llm.Completion:
        completion = real_complete(*args, **kwargs)  # type: ignore[arg-type]
        _delete_source(engine, source_id)
        return completion

    monkeypatch.setattr(llm, "complete", complete_then_delete)

    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    assert _artifacts(engine, source_id, models.ArtifactKind.SUMMARY) == []
    assert _cards(engine, source_id) == []
    assert len(_llm_calls(engine)) == 1
    assert _only_job(engine).status == models.JobStatus.DONE.value


def test_a_missing_text_artifact_is_retried(engine: sqlalchemy.Engine) -> None:
    """Without fetched text the job raises so the loop retries, and makes no model call."""
    source_id = _add_source(engine, text=None)
    _enqueue(engine, source_id, models.JobKind.ANALYZE)

    loop.run_one(engine, handlers=handlers.HANDLERS)

    job = _only_job(engine)
    assert (job.attempts, job.status) == (1, models.JobStatus.QUEUED.value)
    assert _llm_calls(engine) == []


def test_user_message_wraps_the_text_below_the_source_details() -> None:
    """The source's details come first, then the text inside <text> tags."""
    message = prompts.user_message(kind=models.SourceKind.ARTICLE, title=None, url="https://example.com/a", text="body")

    assert message.startswith("Source kind: article\nTitle: (none)\nURL: https://example.com/a")
    assert message.endswith("<text>\nbody\n</text>")


def test_model_text_caps_untimed_text() -> None:
    """Only the first 200,000 characters of untimed text reach the model."""
    text = prompts.model_text({"text": "§" * (prompts.MAX_TEXT_CHARACTERS + 50)})

    assert text.count("§") == 200_000


def test_a_primer_writes_no_cards_and_drops_a_foundation_block(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """The primer is stored without the foundation-cards block an older prompt asked for, and no card is written."""
    source_id = _add_source(engine, text=GREATWORK_TEXT)
    _enqueue(engine, source_id, models.JobKind.PRIMER)

    with replay("primer_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    [primer] = _artifacts(engine, source_id, models.ArtifactKind.PRIMER)
    assert primer.prompt_version == prompts.PRIMER_PROMPT_VERSION
    assert "<foundation_cards>" not in primer.content["markdown"]
    assert "</foundation_cards>" not in primer.content["markdown"]
    assert _cards(engine, source_id) == []
    _assert_embed_queued(engine, source_id)


def test_split_primer_output_cuts_the_cards_block_and_caps_it() -> None:
    """A valid block leaves the primer's markdown and at most three cards."""
    cards = [{"question": f"Q{index}?", "answer": f"A{index}."} for index in range(4)]
    text = f"# Primer\n\nBody.\n\n<foundation_cards>{json.dumps(cards)}</foundation_cards>\n"

    output = prompts.split_primer_output(text)

    assert output.markdown == "# Primer\n\nBody."
    assert [(card.question, card.answer) for card in output.foundation_cards] == [
        ("Q0?", "A0."),
        ("Q1?", "A1."),
        ("Q2?", "A2."),
    ]


def test_split_primer_output_reads_each_cards_detail_and_none_from_an_older_primer() -> None:
    """A card's detail lines come through; a card written before cards had detail has none."""
    cards = [{"question": "Q?", "answer": "A.", "detail": ["Why.", "So."]}, {"question": "Old?", "answer": "B."}]
    text = f"# P\n\nBody.\n\n<foundation_cards>{json.dumps(cards)}</foundation_cards>"

    output = prompts.split_primer_output(text)

    assert [card.detail for card in output.foundation_cards] == [["Why.", "So."], []]


def test_split_primer_output_keeps_a_tag_mentioned_mid_text_before_the_real_block() -> None:
    """The block is the last opening tag, so an earlier mention stays in the markdown with the body after it."""
    cards = [{"question": "Q?", "answer": "A."}]
    body = "# P\n\nWe use a <foundation_cards> tag here.\n\nMore body."
    text = f"{body}\n\n<foundation_cards>{json.dumps(cards)}</foundation_cards>"

    output = prompts.split_primer_output(text)

    assert output.markdown == body
    assert [(card.question, card.answer) for card in output.foundation_cards] == [("Q?", "A.")]


def test_split_primer_output_drops_text_after_the_closing_tag() -> None:
    """Chatter after the block neither hides the cards nor leaves the raw tag in the markdown."""
    cards = [{"question": "Q?", "answer": "A."}]
    text = f"# P\n\nBody.\n\n<foundation_cards>{json.dumps(cards)}</foundation_cards>\n\nHope this helps!"

    output = prompts.split_primer_output(text)

    assert output.markdown == "# P\n\nBody."
    assert [(card.question, card.answer) for card in output.foundation_cards] == [("Q?", "A.")]


def test_split_primer_output_keeps_a_primer_without_cards_whole() -> None:
    """An older recording, or a model that left the block out, keeps all its text and has no cards."""
    text = "# Primer\n\nBody with <foundation_cards> mentioned mid-text.\n\nMore."

    output = prompts.split_primer_output(text)

    assert output == prompts.PrimerOutput(markdown=text, foundation_cards=[])


@pytest.mark.parametrize(
    "block",
    ['[{"question": "Q?", "answer": "A."', '[{"question": "", "answer": "A."}]', '{"question": "Q?"}'],
    ids=["broken-json", "empty-question", "not-a-list"],
)
def test_split_primer_output_drops_a_malformed_block(block: str) -> None:
    """A malformed block costs the cards, never the primer."""
    output = prompts.split_primer_output(f"# Primer\n\nBody.\n<foundation_cards>{block}</foundation_cards>")

    assert output == prompts.PrimerOutput(markdown="# Primer\n\nBody.", foundation_cards=[])


def test_preferences_block_is_empty_without_notes() -> None:
    """A user who said nothing about cards adds nothing to the message."""
    assert prompts.preferences_block([]) == ""


def test_preferences_block_lists_each_note_in_order() -> None:
    """Care notes and dropped questions each get their own line, in the order given."""
    block = prompts.preferences_block(
        [
            card_rows.PreferenceNote(kind=models.CardPreferenceKind.CARE, note=CARE_NOTE),
            card_rows.PreferenceNote(kind=models.CardPreferenceKind.DROP, note=DROP_QUESTION),
        ]
    )

    assert block.startswith("\n\n<card_preferences>\n")
    expected_lines = f"- cares about: {CARE_NOTE}\n- doesn't want cards like: {DROP_QUESTION}"
    assert block.endswith(f"{expected_lines}\n</card_preferences>")


@pytest.mark.usefixtures("no_embed_jobs")
def test_reanalyzing_keeps_an_ask_edit_current(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """After an applied Ask edit, analyze's version 3 is stored but not current."""
    source_id = _add_source(engine, text=GREATWORK_TEXT)
    _enqueue(engine, source_id, models.JobKind.ANALYZE)
    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    with sqlalchemy.orm.Session(engine) as db:
        source = db.get_one(models.Source, source_id)
        changes.lock_user_writes(db, source.user_id)
        target = versions.Target(kind=models.EditTarget.SUMMARY, id=source_id)
        edited = {**versions.current(db, target=target).content, "gist": "The owner's own gist."}
        versions.write(
            db, target=target, content=edited, origin=models.VersionOrigin.CHAT_EDIT, instruction="Mine",
            derived_from=1,
        )  # fmt: skip
        db.commit()

    _enqueue(engine, source_id, models.JobKind.ANALYZE)
    with replay("analyze_greatwork"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    summaries = _artifacts(engine, source_id, models.ArtifactKind.SUMMARY)
    assert [(summary.version, summary.is_current, summary.origin) for summary in summaries] == [
        (1, False, "archie"),
        (2, True, "chat_edit"),
        (3, False, "archie"),
    ]


def _add_source(
    engine: sqlalchemy.Engine,
    *,
    text: str | None,
    kind: models.SourceKind = models.SourceKind.ARTICLE,
    title: str = GREATWORK_TITLE,
    is_whitelisted: bool = True,
) -> uuid.UUID:
    """A user with a processing source, plus a current text artifact unless `text` is None."""
    source_id = uuid.uuid4()
    with sqlalchemy.orm.Session(engine) as db:
        user = models.User(apple_sub=f"sub-{uuid.uuid4()}", is_whitelisted=is_whitelisted)
        db.add(user)
        db.flush()

        changes.lock_user_writes(db, user.id)
        source = models.Source(
            id=source_id,
            user_id=user.id,
            url=GREATWORK_URL,
            normalized_url=GREATWORK_URL,
            title=title,
            kind=kind.value,
            state=models.SourceState.INBOX.value,
            intent=models.SourceIntent.QUEUE.value,
            change_seq=changes.next_change_seq(),
        )
        db.add(source)
        db.flush()
        pipeline.set_processing(db, source=source, status=models.ProcessingStatus.PROCESSING)
        if text is not None:
            pipeline.write_artifact(
                db,
                source=source,
                kind=models.ArtifactKind.TEXT,
                content={"text": text},
                model=None,
                prompt_version=None,
            )
        db.commit()
    return source_id


def _choose_topics(engine: sqlalchemy.Engine, source_id: uuid.UUID, *, filed_domain: Domain | None = None) -> None:
    """Mark the source's user as having chosen topics, and the source as filed under `filed_domain` if given."""
    with sqlalchemy.orm.Session(engine) as db:
        source = db.get_one(models.Source, source_id)
        changes.lock_user_writes(db, source.user_id)
        db.get_one(models.User, source.user_id).topics_chosen_at = sqlalchemy.func.now()
        if filed_domain is not None:
            source.domain = filed_domain.value
        db.commit()


def _add_chat_card(engine: sqlalchemy.Engine, source_id: uuid.UUID) -> int:
    """A live card on the source, as a chat's Save puts there; returns its change position."""
    with sqlalchemy.orm.Session(engine) as db:
        source = db.get_one(models.Source, source_id)
        changes.lock_user_writes(db, source.user_id)
        card = models.Card(
            id=uuid.uuid4(),
            user_id=source.user_id,
            source_id=source_id,
            kind=models.CardKind.CONCEPT.value,
            question="What makes great work?",
            answer="Curiosity, delight and the desire to do something impressive.",
            change_seq=changes.next_change_seq(),
        )
        db.add(card)
        db.commit()
        return card.change_seq


def _enqueue(engine: sqlalchemy.Engine, source_id: uuid.UUID, *steps: models.JobKind) -> None:
    with sqlalchemy.orm.Session(engine) as db:
        source = db.get_one(models.Source, source_id)
        for step in steps:
            jobs.enqueue(db, kind=step, user_id=source.user_id, payload={pipeline.SOURCE_ID_KEY: str(source_id)})
        db.commit()


def _delete_source(engine: sqlalchemy.Engine, source_id: uuid.UUID) -> None:
    with sqlalchemy.orm.Session(engine) as db:
        db.get_one(models.Source, source_id).deleted_at = sqlalchemy.func.now()
        db.commit()


def _source(engine: sqlalchemy.Engine, source_id: uuid.UUID) -> models.Source:
    with sqlalchemy.orm.Session(engine) as db:
        return db.get_one(models.Source, source_id)


def _artifacts(
    engine: sqlalchemy.Engine, source_id: uuid.UUID, kind: models.ArtifactKind
) -> list[models.SourceArtifact]:
    with sqlalchemy.orm.Session(engine) as db:
        return list(
            db.scalars(
                sqlalchemy.select(models.SourceArtifact)
                .where(models.SourceArtifact.source_id == source_id, models.SourceArtifact.kind == kind.value)
                .order_by(models.SourceArtifact.version)
            )
        )


def _cards(engine: sqlalchemy.Engine, source_id: uuid.UUID) -> list[models.Card]:
    with sqlalchemy.orm.Session(engine) as db:
        return list(db.scalars(sqlalchemy.select(models.Card).where(models.Card.source_id == source_id)))


def _llm_calls(engine: sqlalchemy.Engine) -> list[models.LlmCall]:
    with sqlalchemy.orm.Session(engine) as db:
        return list(db.scalars(sqlalchemy.select(models.LlmCall).order_by(models.LlmCall.id)))


def _jobs(engine: sqlalchemy.Engine) -> list[models.Job]:
    with sqlalchemy.orm.Session(engine) as db:
        return list(db.scalars(sqlalchemy.select(models.Job).order_by(models.Job.id)))


def _assert_embed_queued(engine: sqlalchemy.Engine, source_id: uuid.UUID) -> None:
    """Exactly one queued `embed` job exists, for this source's text."""
    [embed] = [job for job in _jobs(engine) if job.kind == models.JobKind.EMBED.value]
    assert embed.status == models.JobStatus.QUEUED.value
    assert embed.payload[jobs.ITEM_KIND_KEY] == "source"
    assert embed.payload[jobs.ITEM_ID_KEY] == str(source_id)


def _only_job(engine: sqlalchemy.Engine) -> models.Job:
    # The `embed` job a step queues is checked by `_assert_embed_queued`, not here.
    [job] = [job for job in _jobs(engine) if job.kind != models.JobKind.EMBED.value]
    return job
