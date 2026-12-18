#!/bin/bash
# Deploys a commit of this checkout (default HEAD) to the T3 Code (Fork) app. A running app that
# builds deploys it itself (apps/desktop/src/updates/DesktopForkUpdates.ts), so the build finishes
# even if the agent turn that asked dies. Otherwise this script builds in a worktree beside this
# one, so edits other sessions have not committed stay out of the build, and installs with that
# worktree's scripts/fork-desktop-install.sh. One build runs at a time, and a commit the installed
# build already contains is skipped. A deployed commit on main is then pushed to origin/main,
# fast-forward only. `build <commit> <dir>`, which the app runs, builds a commit into <dir>
# without installing it.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
worktree="$(dirname "$repo")/$(basename "$repo")-deploy"
deploy_dir="$HOME/.t3/userdata/fork-deploy"
lock="$deploy_dir/deploy.lock"
app_name="T3 Code (Fork)"

app_file_field() { sed -n "s/.*\"$1\":\"\{0,1\}\([^\",}]*\).*/\1/p" "$deploy_dir/app.json" 2>/dev/null || true; }

installed_commit() {
  /usr/libexec/PlistBuddy -c "Print :T3ForkCommit" "/Applications/${app_name}.app/Contents/Info.plist" \
    2>/dev/null || true
}

installed_contains() {
  # $1 commit. A build with uncommitted edits never counts.
  local installed
  installed="$(installed_commit)"
  case "$installed" in "" | *-dirty) return 1 ;; esac
  git -C "$repo" merge-base --is-ancestor "$1" "$installed" 2>/dev/null
}

take_lock() {
  mkdir -p -m 700 "$deploy_dir"
  if ! shlock -f "$lock" -p $$; then
    echo "Waiting for the build in process $(cat "$lock" 2>/dev/null) to finish..."
    until shlock -f "$lock" -p $$; do
      sleep 2
    done
  fi
  trap 'rm -f "$lock"' EXIT
}

push_deployed() {
  # $1 commit
  local short
  short="$(git -C "$repo" rev-parse --short "$1")"
  if ! git -C "$repo" merge-base --is-ancestor "$1" refs/heads/main; then
    echo "Did not push $short: it is not on main."
  elif git -C "$repo" merge-base --is-ancestor "$1" refs/remotes/origin/main 2>/dev/null; then
    echo "origin/main already contains $short."
  elif git -C "$repo" push --quiet origin "$1:refs/heads/main"; then
    echo "Pushed $short to origin/main."
  else
    echo "Deployed $short but could not push it to origin/main." >&2
  fi
}

prepare_worktree() {
  # $1 commit
  if [ -e "$worktree/.git" ]; then
    git -C "$worktree" checkout --quiet --force --detach "$1"
    git -C "$worktree" clean --quiet -fd
  else
    git -C "$repo" worktree add --detach "$worktree" "$1"
  fi
  (cd "$worktree" && vp i)
  bash "$worktree/scripts/fork-move-migrations.sh"
  if [ -n "$(git -C "$worktree" status --porcelain)" ]; then
    echo "$1 adds numbered migrations to Migrations/. Run scripts/fork-move-migrations.sh in" \
      "$repo, commit the move, and deploy again." >&2
    exit 1
  fi
}

# Asks the running app to build and install $1. Returns 1 when the app does not take the request.
deploy_through_app() {
  local pid id request result status message app gone=0 contained=""
  pid="$(app_file_field pid)"
  [ "$(app_file_field protocol)" -ge 3 ] 2>/dev/null && kill -0 "$pid" 2>/dev/null || return 1
  id="$(date +%Y%m%d%H%M%S)-$$"
  request="$deploy_dir/deploy.json"
  printf '{"id":"%s","commit":"%s"}\n' "$id" "$1" >"$request.pending"
  mv "$request.pending" "$request"
  for _ in $(seq 20); do
    [ -e "$request" ] || break
    sleep 0.5
  done
  if [ -e "$request" ]; then
    rm -f "$request"
    echo "$app_name did not pick up the deploy request; building here instead."
    return 1
  fi
  echo "$app_name is building $1 (log: $HOME/.t3/userdata/logs/fork-deploy.log)..."
  result="$deploy_dir/result-$id"
  for _ in $(seq 3600); do
    [ -e "$result" ] && break
    # An app that quits (another deploy's restart, the user) drops the request with its build. A
    # restart that installs this commit reports through the reopened app, so check the bundle first.
    if ! kill -0 "$pid" 2>/dev/null; then
      if installed_contains "$1"; then
        contained=1
        break
      fi
      app="$(app_file_field pid)"
      if [ "$app" != "$pid" ] && kill -0 "$app" 2>/dev/null; then
        echo "$app_name restarted before it built $1; asking again."
        deploy_through_app "$1"
        return
      fi
      gone=$((gone + 1))
      if [ "$gone" -ge 300 ]; then
        echo "$app_name quit before it built $1; building here instead."
        return 1
      fi
    fi
    sleep 1
  done
  if [ -n "$contained" ]; then
    echo "The installed build ($(installed_commit)) already contains $1."
  elif [ -e "$result" ]; then
    read -r status message <"$result"
    rm -f "$result"
    echo "$message"
    [ "$status" = ok ] || exit 1
  else
    echo "No deploy result after an hour; see $HOME/.t3/userdata/logs/fork-deploy.log." >&2
    exit 1
  fi
  # A warm install keeps the app's process; a restart brings a new one, which rewrites app.json.
  for _ in $(seq 240); do
    if kill -0 "$(app_file_field pid)" 2>/dev/null; then
      echo "$app_name $(app_file_field version) is running."
      push_deployed "$1"
      exit 0
    fi
    sleep 0.5
  done
  echo "$app_name was installed but has not started yet." >&2
  exit 1
}

if [ "${1:-}" = build ]; then
  commit="$(git -C "$repo" rev-parse --verify "${2:?usage: $0 build <commit> <dir>}^{commit}")"
  take_lock
  prepare_worktree "$commit"
  bash "$worktree/scripts/fork-desktop-install.sh" --stage "${3:?usage: $0 build <commit> <dir>}"
  exit
fi

commit="$(git -C "$repo" rev-parse --verify "${1:-HEAD}^{commit}")"
if installed_contains "$commit"; then
  echo "The installed build ($(installed_commit)) already contains $commit."
  push_deployed "$commit"
  exit 0
fi

mkdir -p -m 700 "$deploy_dir"
deploy_through_app "$commit" || true

take_lock
prepare_worktree "$commit"
bash "$worktree/scripts/fork-desktop-install.sh"
push_deployed "$commit"
