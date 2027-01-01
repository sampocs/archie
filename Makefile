UV := $(shell which uv)
UV_RUN := $(UV) run

# The Python members of the workspace — everything mypy and pytest should see.
PY_TARGETS := packages services

# Fail early with a friendly pointer if uv isn't installed.
define check_uv
	@if [ -z "$(UV)" ]; then \
		echo "ERROR: uv is not installed or not in PATH."; \
		echo "Install it from: https://docs.astral.sh/uv/getting-started/installation/"; \
		exit 1; \
	fi
endef

###################################################
##            Setup and Formatting               ##
###################################################

install:
	$(check_uv)
	$(UV) sync

# Everything a fresh checkout needs. ~/.agents/bin/new-worktree runs it in each new worktree.
setup: install
	cd app && npm ci --silent

check:
	@$(UV_RUN) ruff check .
	@$(UV_RUN) ruff format --check --diff .

check-types:
	@$(UV_RUN) mypy $(PY_TARGETS)

format:
	@$(UV_RUN) ruff check --fix .
	@$(UV_RUN) ruff format .

lint: check check-types

tidy: format lint

###################################################
##                   Tests                       ##
###################################################

# Postgres-backed tests run on up to 8 parallel workers, each with its own database (see conftest.py).
PYTEST_PARALLEL := -n auto --maxprocesses=8

test:
	@$(UV_RUN) pytest $(PYTEST_PARALLEL) --color=yes

# One Postgres server (port 5434, data kept in the main checkout) serves every worktree. The main checkout keeps the
# `archie` / `archie_test` databases, API port 8000 and Metro port 8081; each other worktree gets its own databases and
# ports, derived from its folder, so parallel tasks never empty each other's data or fight over a port.
MAIN_CHECKOUT := $(abspath $(dir $(shell git rev-parse --path-format=absolute --git-common-dir)))
WORKTREE_SLUG := $(shell basename "$(CURDIR)" | tr -c 'a-zA-Z0-9\n' '_' | tr 'A-Z' 'a-z')
ifeq ($(CURDIR),$(MAIN_CHECKOUT))
DB_SUFFIX :=
API_PORT ?= 8000
METRO_PORT ?= 8081
else
WORKTREE_SLOT := $(shell printf '%s' "$(CURDIR)" | cksum | awk '{print $$1 % 900 + 1}')
DB_SUFFIX := _$(WORKTREE_SLUG)
API_PORT ?= $(shell echo $$((18000 + $(WORKTREE_SLOT))))
METRO_PORT ?= $(shell echo $$((19000 + $(WORKTREE_SLOT))))
endif
LOCAL_DATABASE := archie$(DB_SUFFIX)
LOCAL_DATABASE_URL := postgresql+psycopg://archie:archie@127.0.0.1:5434/$(LOCAL_DATABASE)
LOCAL_TEST_DATABASE_URL := postgresql+psycopg://archie:archie@127.0.0.1:5434/archie_test$(DB_SUFFIX)
export ARCHIE_PG_DATA := $(MAIN_CHECKOUT)/.data/postgres
# The Maestro runner scripts read these to reach this worktree's API and drive this worktree's simulator.
export ARCHIE_API_URL := http://localhost:$(API_PORT)
SIM_NAME := Archie $(WORKTREE_SLUG)
SIM_DEVICE_TYPE ?= iPhone 17 Pro
export MAESTRO_DEVICE ?= $(if $(DB_SUFFIX),$(shell xcrun simctl list devices 2>/dev/null | grep -F "$(SIM_NAME) " | grep -oE '[0-9A-F-]{36}' | head -1))
# Whichever container holds port 5434 (it may have been started from another worktree); without one (a CI runner's
# own Postgres) the host's client tools are used.
PG_CONTAINER = $(shell docker ps --filter publish=5434 --format '{{.Names}}' 2>/dev/null | head -1)
PG_EXEC = $(if $(PG_CONTAINER),docker exec -i $(PG_CONTAINER),env PGHOST=127.0.0.1 PGPORT=5434 PGPASSWORD=archie)
# The runner scripts query this worktree's development database through it.
export ARCHIE_PSQL = $(PG_EXEC) psql -q -U archie $(LOCAL_DATABASE)

# Start local Postgres (development + test databases) unless one already answers on 5434; wait until it is ready.
db-up:
	@nc -z 127.0.0.1 5434 2>/dev/null || docker compose up -d --wait postgres

db-down:
	@docker compose down

# Create this worktree's development database if it is missing (the test databases make themselves).
db-create: db-up
	@$(PG_EXEC) psql -U archie -d archie -tAc "SELECT 1 FROM pg_database WHERE datname = '$(LOCAL_DATABASE)'" | grep -q 1 \
		|| $(PG_EXEC) createdb -U archie $(LOCAL_DATABASE)

# Run only the Postgres-backed tests against this worktree's test database.
test-db: db-up
	@TEST_DATABASE_URL=$(LOCAL_TEST_DATABASE_URL) $(UV_RUN) pytest $(PYTEST_PARALLEL) --color=yes -m postgres

# This worktree's databases, ports and simulator.
env-info:
	@echo "dev database:  $(LOCAL_DATABASE)"
	@echo "test database: archie_test$(DB_SUFFIX)"
	@echo "API:           $(ARCHIE_API_URL)"
	@echo "Metro port:    $(METRO_PORT)"
	@echo "simulator:     $(if $(DB_SUFFIX),$(SIM_NAME) $(MAESTRO_DEVICE),the booted one)"

# List every remaining scaffold marker, or report a clean tree.
scaffold:
	@grep -rn "SCAFFOLD" packages services conftest.py 2>/dev/null || echo "✓ no scaffold markers left"

###################################################
##               Local Execution                 ##
###################################################

# Apply migrations to the local development database.
migrate-local: db-create
	@DATABASE_URL=$(LOCAL_DATABASE_URL) $(UV_RUN) archie-db upgrade

# The API on $(API_PORT) against this worktree's development database, in dev mode (test routes on).
start-api-local: migrate-local
	@DATABASE_URL=$(LOCAL_DATABASE_URL) ARCHIE_ENV=dev $(UV_RUN) uvicorn archie_api.main:app --host 0.0.0.0 --port $(API_PORT) --reload

start-worker-local: migrate-local
	@DATABASE_URL=$(LOCAL_DATABASE_URL) ARCHIE_ENV=dev $(UV_RUN) archie-worker

# Both processes, as the container runs them (Ctrl-C stops both).
start-local: db-create
	@DATABASE_URL=$(LOCAL_DATABASE_URL) ARCHIE_ENV=dev $(UV_RUN) archie-setup-database
	@DATABASE_URL=$(LOCAL_DATABASE_URL) ARCHIE_ENV=dev PORT=$(API_PORT) $(UV_RUN) archie-launch

###################################################
##                   Maestro                     ##
###################################################

# Maestro drives the debug app on the booted simulator; see maestro/README.md for the setup.
MAESTRO_PATH := /opt/homebrew/opt/openjdk@17/bin:$(HOME)/.maestro/bin:$(PATH)
MAESTRO := PATH="$(MAESTRO_PATH)" maestro $(if $(MAESTRO_DEVICE),--device $(MAESTRO_DEVICE))
# `make maestro` runs these; `make maestro MAESTRO_FLOWS="add_link favorites"` runs a subset.
MAESTRO_FLOWS ?= add_link sign_out source_page library_queue today_queue library_search favorites collections takes topics finish_item topic_picker today_primer

# Empty the local development database's synced data so a flow never sees leftovers from an earlier run.
reset-local-data: db-create
	@$(PG_EXEC) psql -q -U archie $(LOCAL_DATABASE) -c "TRUNCATE applied_actions, jobs, card_preferences, reviews, cards, briefs, topic_primers, topics, sources, sessions, users RESTART IDENTITY CASCADE"

# The flows that only need a running backend (`make start-local` in another terminal). To run only the flows a change
# could break, use `make maestro-affected`.
# source_page and today_primer call Anthropic for real, so a run spends a few cents.
maestro: reset-local-data
	@$(MAESTRO) test $(foreach flow,$(MAESTRO_FLOWS),maestro/$(flow).yaml)

# The podcast flow resolves and summarizes a real episode, so it spends real API credits; run it on purpose.
maestro-podcast: reset-local-data
	@$(MAESTRO) test maestro/add_podcast.yaml

# Delivers a newsletter through the ingest endpoint (needs INGEST_SECRET and the owner's keys in .env; a few cents).
maestro-newsletter: reset-local-data
	@maestro/run_newsletter.sh

# Delivers a signup confirmation email through the ingest endpoint and confirms it (needs INGEST_SECRET in .env; free).
maestro-confirm: reset-local-data
	@maestro/run_confirm_email.sh

# Notes: the refresher, the note page and Done; seeding and saving a chat's cards use no model, but the Today banner tap runs one real Ask turn (a few cents).
maestro-notes: reset-local-data
	@maestro/run_notes.sh

# Delivers Morning Brew's newsletter as an unknown sender, blocks it from its Library card, then re-delivers it (needs INGEST_SECRET in .env; free).
maestro-allowlist: reset-local-data
	@maestro/run_sender_allowlist.sh

# Delivers a news newsletter and an essay, then reads the brief (needs INGEST_SECRET and the owner's keys in .env; a few cents).
maestro-brief: reset-local-data
	@maestro/run_brief.sh

# Saves a seeded chat's cards, reviews them from Today, grades a typed answer, drops the rest.
# Spends a few cents (one grade); run it on purpose.
maestro-review: reset-local-data
	@maestro/run_review.sh

# Spends a few cents of the owner's Anthropic key (a Sonnet cleanup and Haiku cards); local backend only.
maestro-takes-clean: reset-local-data
	@$(MAESTRO) test maestro/takes_clean.yaml

# Starts and stops the backend itself, to take the phone offline mid-flow.
# A book: the + sheet's title lookup (live Open Library), Reading, and its primer in Up next.
# Spends a few cents (one book primer); run it on purpose.
maestro-books: reset-local-data
	@$(MAESTRO) test maestro/books.yaml

# Ask: answers, embeddings and a card set spend real API credits (a few cents); see maestro/README.md.
maestro-ask: reset-local-data
	@$(MAESTRO) test maestro/ask.yaml

# Edits through chat: analyze, embeddings and an Ask answer spend real API credits (a few cents); see maestro/README.md.
maestro-edit: reset-local-data
	@$(MAESTRO) test maestro/edit.yaml

# Make cards now: seeds a processed item (no model), then opens the chat for its cards twice, each sending one real question
# (a cent or two).
maestro-make-cards-now: reset-local-data
	@$(MAESTRO) test -e ARCHIE_API_URL=$(ARCHIE_API_URL) maestro/make_cards_now.yaml

# Cards from a chat: seeds a chat holding a card-set proposal (no model), saves it with one card unticked, opens the item.
maestro-chat-cards: reset-local-data
	@maestro/run_chat_cards.sh

# Imports a shared Claude chat (CLAUDE_SHARE_URL) into Ask through Add, reading it from claude.ai; spends nothing.
maestro-claude-import: reset-local-data
	@maestro/run_claude_import.sh

# Card changes from a card's chat: seeds a card and a card-changes proposal on its item (no model), applies and undoes it.
maestro-card-changes: reset-local-data
	@maestro/run_card_changes.sh

# A page that refuses the server (a dev route): the phone reads it instead. Spends nothing.
maestro-blocked-page: reset-local-data
	@maestro/run_blocked_page.sh

# Problems banner: seeds a failed summary job through the dev route, then checks Today's banner and its sheet.
maestro-problems: reset-local-data
	@maestro/run_problems.sh

maestro-offline: reset-local-data
	@maestro/run_offline.sh

# Only the flows this branch's changes could break (see scripts/maestro_affected.py); FREE_ONLY=1 skips paid flows.
maestro-affected:
	@python3 scripts/maestro_affected.py --run $(if $(FREE_ONLY),--free-only)

# This worktree's own simulator ("Archie <worktree>"), created on first use and booted. The main checkout keeps using
# whichever simulator is booted.
sim:
	@xcrun simctl list devices | grep -qF "$(SIM_NAME) (" || xcrun simctl create "$(SIM_NAME)" "$(SIM_DEVICE_TYPE)" >/dev/null
	@xcrun simctl bootstatus "$(SIM_NAME)" -b >/dev/null && echo "$(SIM_NAME) booted"

# The debug app on this worktree's simulator, with Metro on this worktree's port and the API at this worktree's backend.
# `--port` reaches xcodebuild only as an environment variable, which Xcode 27 no longer turns into a build setting, so
# the app's Info.plist got an empty RCTMetroPort and looked for Metro on 8081. An xcconfig makes the port a real build
# setting for every target; it lives in .expo (gitignored, outside ios/) so `expo prebuild` leaves it alone.
APP_XCCONFIG := $(CURDIR)/app/.expo/app-ios.xcconfig
# `npm ci` deletes the sqlite3.{c,h} that expo-sqlite's podspec copies into node_modules only at `pod install`, so the
# next build picks up the SDK's sqlite3.h and fails with "cannot find 'exsqlite3_errmsg'". When node_modules is newer
# than the last build, pod install runs again and this checkout's own clang module cache (one built against the wrong
# header stays stale) is emptied. A per-checkout cache also means clearing it never breaks another worktree's build.
MODULE_CACHE := $(CURDIR)/app/.expo/ModuleCache
MODULE_CACHE_STAMP := $(CURDIR)/app/.expo/module-cache.stamp

app-ios: $(if $(DB_SUFFIX),sim)
	@mkdir -p app/.expo
	@if [ ! -e "$(MODULE_CACHE_STAMP)" ] || [ app/node_modules/.package-lock.json -nt "$(MODULE_CACHE_STAMP)" ]; then \
		echo "node_modules changed: clearing this checkout's module cache and re-running pod install"; \
		rm -rf "$(MODULE_CACHE)"; \
		if [ -d app/ios ]; then cd app/ios && LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 pod install >/dev/null; fi; \
	fi
	@touch "$(MODULE_CACHE_STAMP)"
	@printf 'RCT_METRO_PORT = %s\nMODULE_CACHE_DIR = %s\n' "$(METRO_PORT)" "$(MODULE_CACHE)" > "$(APP_XCCONFIG)"
	@cd app && LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 EXPO_PUBLIC_API_URL=$(if $(DB_SUFFIX),$(ARCHIE_API_URL)) \
		XCODE_XCCONFIG_FILE="$(APP_XCCONFIG)" \
		npx expo run:ios --port $(METRO_PORT) $(if $(DB_SUFFIX),--device "$(SIM_NAME)")

.PHONY: install setup check check-types format lint tidy test db-up db-down test-db scaffold migrate-local reset-local-data start-api-local start-worker-local start-local maestro maestro-podcast maestro-newsletter maestro-confirm maestro-notes maestro-allowlist maestro-brief maestro-review maestro-books maestro-takes-clean maestro-ask maestro-edit maestro-make-cards-now maestro-chat-cards maestro-claude-import maestro-card-changes maestro-problems maestro-blocked-page maestro-offline db-create env-info maestro-affected sim app-ios
