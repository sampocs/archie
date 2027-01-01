# What Archie puts on the Mac

Everything this project leaves on the Mac outside the repo folder itself, and how to remove it. Anything new the
project installs on the Mac (a background job, a container, a folder outside the repo) gets a row here in the same
PR.

## Runs in the background

| What | Where | Cost | Remove |
| --- | --- | --- | --- |
| Phone installs, through the shared [phone-installer](https://github.com/sampocs/phone-installer) job (registered by `phone-install.conf`): installs main's latest app change on the iPhone | One launchd job shared by all of Sam's apps, `~/Library/LaunchAgents/com.sampocs.phone-installer.plist`. Its own [MAC_FOOTPRINT.md](https://github.com/sampocs/phone-installer/blob/main/MAC_FOOTPRINT.md) lists everything it keeps | Nothing stays running. Every 15 min while awake, a few seconds' check. Only on a new app change, with the phone reachable (the Mac can be on battery): one Release build at a time, several minutes of full CPU and a few GB of memory | This app only: `~/.phone-installer/phone-installer unregister archie`. Everything: `~/.phone-installer/uninstall.sh`. Deleting the repo unregisters it on the next pass |

## Files outside the repo

| What | Where | Size | Remove |
| --- | --- | --- | --- |
| phone-installer's build checkout for Archie (its own clone of the repo from GitHub, with node_modules and the iOS build) | `~/.phone-installer/builds/archie/` | About 2 to 3 GB | `~/.phone-installer/phone-installer unregister archie` |
| Local Postgres container and image (`make db-up`) | Docker: container `archie-postgres-1`, image `pgvector/pgvector:pg16`; data in the main checkout's `.data/postgres` | Image about 500 MB | `make db-down`, then `docker image rm pgvector/pgvector:pg16` |
| Git worktrees (`~/.agents/bin/new-worktree`) | `~/.worktrees/archie/` | Up to a few GB each with the app's packages and builds | `git worktree remove <path>` (list them with `git worktree list`) |
| Per-worktree simulators (`make sim`) | Xcode simulators named `Archie <worktree>` | About 1 to 3 GB each once used | `xcrun simctl delete "Archie <worktree>"` (list them with `xcrun simctl list devices \| grep Archie`) |
| Per-worktree databases | Inside the Postgres container above (`archie_<worktree>`, `archie_test_<worktree>`) | Small | Go with the container |
| Xcode build cache for the debug app (`make app-ios`) | `~/Library/Developer/Xcode/DerivedData/Archie-*` | A few GB | `rm -rf ~/Library/Developer/Xcode/DerivedData/Archie-*` |
