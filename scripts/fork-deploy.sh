#!/bin/bash
# Deploys a commit of this checkout (default HEAD) to the T3 Code (Fork) app. It builds in a
# worktree beside this one, so edits other sessions have not committed stay out of the build, and
# installs with that worktree's scripts/fork-desktop-install.sh. One deploy runs at a time, and a
# commit the installed build already contains is skipped.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
worktree="$(dirname "$repo")/$(basename "$repo")-deploy"
commit="$(git -C "$repo" rev-parse --verify "${1:-HEAD}^{commit}")"
lock_dir="$HOME/.t3/userdata/fork-deploy"
lock="$lock_dir/deploy.lock"

mkdir -p -m 700 "$lock_dir"
if ! shlock -f "$lock" -p $$; then
  echo "Waiting for the deploy in process $(cat "$lock" 2>/dev/null) to finish..."
  until shlock -f "$lock" -p $$; do
    sleep 2
  done
fi
trap 'rm -f "$lock"' EXIT

installed="$(/usr/libexec/PlistBuddy -c "Print :T3ForkCommit" \
  "/Applications/T3 Code (Fork).app/Contents/Info.plist" 2>/dev/null || true)"
case "$installed" in
  "" | *-dirty) ;;
  *)
    if git -C "$repo" merge-base --is-ancestor "$commit" "$installed" 2>/dev/null; then
      echo "The installed build ($installed) already contains $commit."
      exit 0
    fi
    ;;
esac

if [ -e "$worktree/.git" ]; then
  git -C "$worktree" checkout --quiet --force --detach "$commit"
  git -C "$worktree" clean --quiet -fd
else
  git -C "$repo" worktree add --detach "$worktree" "$commit"
fi
(cd "$worktree" && vp i)
bash "$worktree/scripts/fork-move-migrations.sh"
if [ -n "$(git -C "$worktree" status --porcelain)" ]; then
  echo "$commit adds numbered migrations to Migrations/. Run scripts/fork-move-migrations.sh in" \
    "$repo, commit the move, and deploy again." >&2
  exit 1
fi
bash "$worktree/scripts/fork-desktop-install.sh"
