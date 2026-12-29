"""Pick the Maestro flows a change could break, and optionally run them.

Usage:
    python3 scripts/maestro_affected.py [--base origin/main | --all] [--free-only] [--run]

A change is everything on this branch since it left `--base`, plus uncommitted and untracked files. Each changed path
maps to flows three ways: a changed flow or runner script picks itself; an app file picks the flows of its feature
area (`AREA_FLOWS`); and any `testID` an app file declares picks every flow that taps or waits on that id. Shared
app plumbing (the database, sync, the API client, shared UI, native config) picks the `CORE_FLOWS` smoke set.
Backend-only changes and jest files pick nothing: the Python e2e suite already drives the API the way the phone does.

Prints the `make` commands to run, cheapest first; `--run` runs them in order and stops at the first failure.
Standard library only.
"""

from __future__ import annotations

import argparse
import dataclasses
import pathlib
import re
import subprocess
import sys
from collections.abc import Callable, Iterable

REPO_ROOT = pathlib.Path(__file__).resolve().parents[1]
MAESTRO_DIR = "maestro"
APP_SRC = "app/src/"
APP_ROUTES = "app/src/app/"
DEFAULT_BASE = "origin/main"
JEST_SUFFIXES = (".test.ts", ".test.tsx")

# Reads a repo-relative file, or gives None once it is gone (a deleted file).
TextReader = Callable[[str], str | None]

# The flows `make maestro` runs in one Maestro call; a subset is passed as MAESTRO_FLOWS.
DEFAULT_TARGET = "maestro"
DEFAULT_GROUP = (
    "add_link",
    "sign_out",
    "source_page",
    "library_queue",
    "today_queue",
    "library_search",
    "favorites",
    "collections",
    "takes",
    "topics",
    "finish_item",
    "topic_picker",
    "today_primer",
)


@dataclasses.dataclass(frozen=True)
class Runner:
    """How a flow is run: its make target, and whether a run spends real model credits."""

    target: str
    paid: bool


# Flows outside the default group, by the make target (and seeding script) that runs them.
RUNNERS: dict[str, Runner] = {
    "source_page": Runner(target=DEFAULT_TARGET, paid=True),
    "today_primer": Runner(target=DEFAULT_TARGET, paid=True),
    "add_podcast": Runner(target="maestro-podcast", paid=True),
    "newsletter_1_login": Runner(target="maestro-newsletter", paid=True),
    "newsletter_2_go_deeper": Runner(target="maestro-newsletter", paid=True),
    "confirm_email": Runner(target="maestro-confirm", paid=False),
    "notes": Runner(target="maestro-notes", paid=True),
    "sender_allowlist": Runner(target="maestro-allowlist", paid=False),
    "sender_blocked_stays_gone": Runner(target="maestro-allowlist", paid=False),
    "brief": Runner(target="maestro-brief", paid=True),
    "review": Runner(target="maestro-review", paid=True),
    "takes_clean": Runner(target="maestro-takes-clean", paid=True),
    "books": Runner(target="maestro-books", paid=True),
    "ask": Runner(target="maestro-ask", paid=True),
    "make_cards_now": Runner(target="maestro-make-cards-now", paid=True),
    "edit": Runner(target="maestro-edit", paid=True),
    "chat_cards": Runner(target="maestro-chat-cards", paid=False),
    "review_browse": Runner(target="maestro-chat-cards", paid=False),
    "chat_takes": Runner(target="maestro-chat-cards", paid=False),
    "chat_cards_update": Runner(target="maestro-chat-cards", paid=False),
    "card_changes": Runner(target="maestro-card-changes", paid=False),
    "claude_import": Runner(target="maestro-claude-import", paid=False),
    "problems": Runner(target="maestro-problems", paid=False),
    "blocked_page": Runner(target="maestro-blocked-page", paid=False),
    "offline_1_login": Runner(target="maestro-offline", paid=False),
    "offline_2_add": Runner(target="maestro-offline", paid=False),
    "offline_3_synced": Runner(target="maestro-offline", paid=False),
}
# Runner scripts whose make target is not `maestro-<script name>`.
SCRIPT_TARGETS = {"run_confirm_email": "maestro-confirm", "run_sender_allowlist": "maestro-allowlist"}
# Needs a Release build on the simulator, so it is only ever named, never run (see maestro/README.md).
MANUAL_FLOWS = frozenset({"share_sheet"})
# The shared preamble: a change to it is a change to every flow, so the smoke set stands in.
PREAMBLE_FLOW = "login"

# A cheap pass over sign-in, adding, syncing and the tab bar.
CORE_FLOWS = ("add_link", "library_queue", "sign_out")

# App areas (`app/src/<area>/` and `app/src/app/<route>`) and the flows that exercise them.
AREA_FLOWS: dict[str, tuple[str, ...]] = {
    "account": ("sign_out", "sender_allowlist"),
    "ask": ("ask", "make_cards_now", "edit", "chat_cards", "card_changes", "notes", "claude_import"),
    "auth": ("sign_out", "topic_picker"),
    "books": ("books",),
    "brief": ("brief",),
    "capture": ("add_link", "collections", "takes", "books"),
    "card": ("chat_cards", "card_changes"),
    "collection": ("collections",),
    "collections": ("collections",),
    "edits": ("edit",),
    "item": ("source_page", "finish_item", "favorites", "newsletter_2_go_deeper"),
    "library": (
        "library_queue",
        "today_queue",
        "library_search",
        "favorites",
        "collections",
        "takes",
        "topics",
        "confirm_email",
        "sender_allowlist",
    ),
    "notes": ("notes",),
    "primer": ("source_page", "today_primer"),
    "problems": ("problems",),
    "reader": ("blocked_page",),
    "review": ("review", "chat_cards"),
    "settings": ("sign_out", "sender_allowlist", "topics"),
    "share": ("share_sheet", "add_link", "claude_import"),
    "sign-in": ("sign_out",),
    "source": ("source_page", "finish_item"),
    "summary": ("source_page",),
    "take": ("takes", "chat_takes"),
    "takes": ("takes", "takes_clean", "chat_takes"),
    "today": ("today_queue", "today_primer", "problems", "brief", "notes"),
    "topic": ("topics",),
    "topic-picker": ("topic_picker",),
    "topics": ("topics", "topic_picker"),
    "add": ("add_link", "collections", "takes", "books", "claude_import"),
    # Pure logic with its own jest coverage and no screen of its own.
    "widget": (),
}

# `testID="queue-row"`, `testID={"x"}` or a template's fixed head (`testID={`queue-row-${id}`}`).
_TEST_ID_IN_SOURCE = re.compile(r"""testID=\{?\s*["'`]([A-Za-z0-9_-]+)""")
# `id: "queue-row-.*"` in a flow: the fixed head is what a source template declares.
_TEST_ID_IN_FLOW = re.compile(r"""id:\s*["']([A-Za-z0-9_-]+)""")


@dataclasses.dataclass(frozen=True)
class Plan:
    """The make commands to run, and the flows that only a person can run."""

    commands: list[str]
    manual: list[str]


def main(argv: list[str] | None = None) -> int:
    """Print (or run) the Maestro commands for this branch's changes."""
    parser = argparse.ArgumentParser(description="Run only the Maestro flows a change could break.")
    parser.add_argument("--base", default=DEFAULT_BASE, help=f"Compare against this ref (default {DEFAULT_BASE}).")
    parser.add_argument("--free-only", action="store_true", help="Skip flows that spend model credits.")
    parser.add_argument("--run", action="store_true", help="Run the commands instead of printing them.")
    parser.add_argument("--all", action="store_true", help="Every flow, whatever changed.")
    args = parser.parse_args(argv)

    flow_ids = flow_test_ids()
    if args.all:
        flows = set(flow_ids) - {PREAMBLE_FLOW}
    else:
        flows = affected_flows(paths=changed_paths(base=args.base), read_text=_read_repo_file, flow_ids=flow_ids)
    plan = plan_for(flows=flows, free_only=args.free_only)

    for flow in plan.manual:
        print(f"# by hand: maestro/{flow}.yaml (see maestro/README.md)")
    if not plan.commands:
        print("# no Maestro flows affected")
        return 0
    for command in plan.commands:
        print(command)
    if not args.run:
        return 0

    for command in plan.commands:
        completed = subprocess.run(command, shell=True, cwd=REPO_ROOT, check=False)
        if completed.returncode != 0:
            return completed.returncode
    return 0


def affected_flows(*, paths: Iterable[str], read_text: TextReader, flow_ids: dict[str, set[str]]) -> set[str]:
    """Every flow the changed `paths` could break."""
    flows: set[str] = set()
    for path in paths:
        flows |= _flows_for_path(path=path, read_text=read_text, flow_ids=flow_ids)
    return flows


def plan_for(*, flows: set[str], free_only: bool) -> Plan:
    """Group `flows` into make commands: free before paid, the default group in one Maestro call."""
    manual = sorted(flows & MANUAL_FLOWS)
    runnable = {flow for flow in flows - MANUAL_FLOWS if not (free_only and _is_paid(flow))}

    default_flows = [flow for flow in DEFAULT_GROUP if flow in runnable]
    targets = sorted({RUNNERS[flow].target for flow in runnable if flow not in DEFAULT_GROUP})
    commands = [f'make {DEFAULT_TARGET} MAESTRO_FLOWS="{" ".join(default_flows)}"'] if default_flows else []
    free_targets = [target for target in targets if not _target_is_paid(target)]
    paid_targets = [target for target in targets if _target_is_paid(target)]
    commands += [f"make {target}" for target in free_targets + paid_targets]
    return Plan(commands=commands, manual=manual)


def flow_test_ids() -> dict[str, set[str]]:
    """Each flow's name and the testIDs it taps or waits on."""
    return {
        flow_file.stem: set(_TEST_ID_IN_FLOW.findall(flow_file.read_text()))
        for flow_file in sorted((REPO_ROOT / MAESTRO_DIR).glob("*.yaml"))
    }


def changed_paths(*, base: str) -> list[str]:
    """Files changed on this branch since `base`, plus uncommitted and untracked ones."""
    commands = (
        ["git", "diff", "--name-only", f"{base}...HEAD"],
        ["git", "diff", "--name-only", "HEAD"],
        ["git", "ls-files", "--others", "--exclude-standard"],
    )
    paths: set[str] = set()
    for command in commands:
        output = subprocess.run(command, cwd=REPO_ROOT, capture_output=True, text=True, check=True).stdout
        paths |= {line for line in output.splitlines() if line}
    return sorted(paths)


def _read_repo_file(path: str) -> str | None:
    file = REPO_ROOT / path
    return file.read_text(errors="ignore") if file.is_file() else None


def _flows_for_path(*, path: str, read_text: TextReader, flow_ids: dict[str, set[str]]) -> set[str]:
    # A flow or its runner script changed: run it (the preamble is every flow's, so the smoke set stands in).
    if path.startswith(f"{MAESTRO_DIR}/"):
        return _flows_for_maestro_file(path=path, flow_ids=flow_ids)

    # Jest files never reach the phone.
    if not path.startswith("app/") or path.endswith(JEST_SUFFIXES):
        return set()
    if not path.startswith(APP_SRC):
        return set(CORE_FLOWS)

    # The area's own flows (shared plumbing like `db/`, `sync/` or `ui/` gets the smoke set), plus every flow that
    # touches a testID this file declares, since a shared component's ids reach screens outside its area.
    area_flows = AREA_FLOWS.get(_app_area(path), CORE_FLOWS)
    declared = set(_TEST_ID_IN_SOURCE.findall(read_text(path) or ""))
    by_id = {flow for flow, ids in flow_ids.items() if ids & declared and flow != PREAMBLE_FLOW}
    return set(area_flows) | by_id


def _flows_for_maestro_file(*, path: str, flow_ids: dict[str, set[str]]) -> set[str]:
    name = pathlib.PurePosixPath(path).stem
    if name == PREAMBLE_FLOW:
        return set(CORE_FLOWS)
    if name in flow_ids:
        return {name}

    # A runner script (`run_notes.sh`): the flows its make target runs.
    script_target = SCRIPT_TARGETS.get(name, f"maestro-{name.removeprefix('run_').replace('_', '-')}")
    return {flow for flow, runner in RUNNERS.items() if runner.target == script_target}


def _app_area(path: str) -> str:
    # `app/src/app/(tabs)/index.tsx` and `app/src/app/_layout.tsx` are the shell every screen sits in.
    if path.startswith(APP_ROUTES):
        route = path.removeprefix(APP_ROUTES).split("/")[0]
        return pathlib.PurePosixPath(route).stem
    return path.removeprefix(APP_SRC).split("/")[0]


def _is_paid(flow: str) -> bool:
    return flow in RUNNERS and RUNNERS[flow].paid


def _target_is_paid(target: str) -> bool:
    return any(runner.paid for runner in RUNNERS.values() if runner.target == target)


if __name__ == "__main__":
    sys.exit(main())
