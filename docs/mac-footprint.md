# What Archie puts on the Mac

Everything this project leaves on the Mac outside the repo folder itself, and how to remove it. Anything new the
project installs on the Mac (a background job, a container, a folder outside the repo) gets a row here in the same
PR. A copy of this file is kept at `~/.archie-mac/README.md` by `scripts/phone_install_agent.sh setup`, so the list
is still there if the repo is deleted.

To remove the background parts in one go, even without the repo: `~/.archie-mac/uninstall.sh`.

## Runs in the background

| What | Where | Cost | Remove |
| --- | --- | --- | --- |
| Phone-install agent (`scripts/phone_install_agent.sh`): installs main's latest app change on the iPhone | launchd job `~/Library/LaunchAgents/com.sampocs.archie.phone-install.plist`, running `~/.archie-mac/phone_install_agent.sh` | Nothing stays running. Every 15 min while awake, a ~2 s check (`git fetch`, phone list). Only on a new app change, with the Mac plugged in and the phone reachable: one Release build, several minutes of full CPU and a few GB of memory | `~/.archie-mac/uninstall.sh`. It also removes itself if the repo is deleted |

## Files outside the repo

| What | Where | Size | Remove |
| --- | --- | --- | --- |
| Agent state: its script copy, the phone's installed commit, the log, the uninstaller | `~/.archie-mac/` | Under 1 MB | `~/.archie-mac/uninstall.sh` |
| The agent's build checkout (a git worktree of the repo, with node_modules and the iOS build) | `~/.archie-mac/build-worktree/` | About 2 to 3 GB | `~/.archie-mac/uninstall.sh` |
| Local Postgres container and image (`make db-up`) | Docker: container `archie-postgres-1`, image `pgvector/pgvector:pg16`; data in the main checkout's `.data/postgres` | Image about 500 MB | `make db-down`, then `docker image rm pgvector/pgvector:pg16` |
| Per-worktree simulators (`make sim`) | Xcode simulators named `Archie <worktree>` | About 1 to 3 GB each once used | `xcrun simctl delete "Archie <worktree>"` (list them with `xcrun simctl list devices \| grep Archie`) |
| Per-worktree databases | Inside the Postgres container above (`archie_<worktree>`, `archie_test_<worktree>`) | Small | Go with the container |
| Xcode build cache for the debug app (`make app-ios`) | `~/Library/Developer/Xcode/DerivedData/Archie-*` | A few GB | `rm -rf ~/Library/Developer/Xcode/DerivedData/Archie-*` |
