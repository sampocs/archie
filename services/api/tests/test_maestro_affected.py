"""Which Maestro flows a change picks, and how they are grouped into make commands."""

from __future__ import annotations

import importlib.util
import pathlib
import sys

REPO_ROOT = pathlib.Path(__file__).parents[3]
SCRIPT = REPO_ROOT / "scripts" / "maestro_affected.py"

_spec = importlib.util.spec_from_file_location("maestro_affected", SCRIPT)
assert _spec and _spec.loader
affected = importlib.util.module_from_spec(_spec)
# Registered before running it: its dataclasses look their module up by name.
sys.modules[_spec.name] = affected
_spec.loader.exec_module(affected)

FLOW_IDS = {
    "login": {"apple-sign-in"},
    "library_queue": {"queue-row-", "library-add"},
    "favorites": {"favorite-row-"},
    "notes": {"chat-screen"},
}


def _flows(*paths: str, sources: dict[str, str] | None = None) -> set[str]:
    files = sources or {}
    return affected.affected_flows(paths=paths, read_text=files.get, flow_ids=FLOW_IDS)


def test_backend_and_jest_changes_pick_no_flows() -> None:
    """The Python e2e suite and jest already cover these; the simulator adds nothing."""
    assert _flows("services/api/archie_api/main.py", "app/src/library/queue.test.ts", "docs/x.md") == set()


def test_an_app_file_picks_its_areas_flows_and_every_flow_using_a_testid_it_declares() -> None:
    """A shared component's ids reach flows outside its area, and a template's fixed head counts as its id."""
    sources = {"app/src/ui/Row.tsx": "<Pressable testID={`queue-row-${id}`} />"}

    assert _flows("app/src/ui/Row.tsx", sources=sources) == set(affected.CORE_FLOWS) | {"library_queue"}
    assert _flows("app/src/item/page.tsx") == set(affected.AREA_FLOWS["item"])
    assert _flows("app/src/app/(tabs)/index.tsx") == set(affected.CORE_FLOWS)


def test_a_changed_flow_picks_itself_a_runner_script_its_flows_and_the_preamble_the_smoke_set() -> None:
    """`login.yaml` runs inside every flow, so changing it is checked by the cheap core set."""
    assert _flows("maestro/favorites.yaml") == {"favorites"}
    assert _flows("maestro/run_notes.sh") == {"notes"}
    assert _flows("maestro/run_confirm_email.sh") == {"confirm_email"}
    assert _flows("maestro/run_sender_allowlist.sh") == {"sender_allowlist", "sender_blocked_stays_gone"}
    assert _flows("maestro/login.yaml") == set(affected.CORE_FLOWS)


def test_the_plan_batches_the_default_group_runs_free_targets_first_and_can_skip_paid_ones() -> None:
    """One Maestro call for the default group (in its own order), then free targets, then paid ones."""
    flows = {"review", "today_primer", "add_link", "problems", "share_sheet"}

    plan = affected.plan_for(flows=flows, free_only=False)
    free_plan = affected.plan_for(flows=flows, free_only=True)

    assert plan.commands == [
        'make maestro MAESTRO_FLOWS="add_link today_primer"',
        "make maestro-problems",
        "make maestro-review",
    ]
    assert plan.manual == ["share_sheet"]
    assert free_plan.commands == ['make maestro MAESTRO_FLOWS="add_link"', "make maestro-problems"]
