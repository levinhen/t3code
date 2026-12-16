#!/bin/bash
# Builds this checkout's desktop app and installs it as "T3 Code (Fork)" beside the official app.
# Both apps use ~/.t3/userdata and the same Electron profile, so only one can run at a time.
# A running Fork app installs the build itself and hands its running ACP, Codex, and Claude turns
# to the new build (see docs/internals/07_server-updates.md). When the build keeps the app's
# desktop shell (Electron and the main process), the app runs this script's `swap` step, restarts
# its backend, and replaces its window without quitting. Otherwise it quits and runs the `apply`
# step, which replaces the bundle and reopens the app on the page it showed. The script returns
# once the new build is running. `--stage <dir>` builds into <dir> without installing, for the
# app's own updater (apps/desktop/src/updates/DesktopForkUpdates.ts).
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
app_name="T3 Code (Fork)"
dest="/Applications/${app_name}.app"
official="/Applications/T3 Code (Beta).app"
out="$repo/.t3/fork-desktop-build"
state="$HOME/.t3/userdata"
deploy_dir="$state/fork-deploy"
backup_dir="$HOME/.t3/backups"
hot_swap_marker="$state/provider-keeper/hot-swap"
app_process='^/Applications/T3 Code \(Fork\)\.app/Contents/MacOS/[^/]+'

# Only the app and its backend count. The provider keeper and kept agents' helpers run the same
# binary and stay up until the reopened app adopts them, so waiting on them stalls a hot swap.
running() { pgrep -qf "$app_process(\$| .*/apps/server/dist/bin\.mjs --bootstrap-fd)"; }
app_file_field() { sed -n "s/.*\"$1\":\"\{0,1\}\([^\",}]*\).*/\1/p" "$deploy_dir/app.json" 2>/dev/null || true; }
json_string() { printf '"%s"' "$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g')"; }
bundle_version() { /usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$1/Contents/Info.plist"; }

finish() {
  # $1 request id, $2 ok|error, $3 message, read by the script that asked for the install.
  echo "$(date '+%F %T') $2: $3"
  printf '%s %s\n' "$2" "$3" >"$deploy_dir/result-$1.pending"
  mv "$deploy_dir/result-$1.pending" "$deploy_dir/result-$1"
}

backup_database() {
  # The fork applies newer migrations to the shared database; keep a copy from before this build.
  local db="$state/statev2.sqlite" tmp="$backup_dir/.partial.sqlite"
  [ -f "$db" ] || return 0
  mkdir -p "$backup_dir"
  rm -f "$tmp" "$tmp-wal" "$tmp-shm"
  if [ -f "$db-wal" ] && [ -f "$db-shm" ]; then
    sqlite3 -readonly "$db" ".backup '$tmp'"
  else
    # A closed WAL database has no -shm, so sqlite3 -readonly cannot open it.
    cp "$db" "$tmp"
    if [ -f "$db-wal" ]; then
      cp "$db-wal" "$tmp-wal"
    fi
  fi
  sqlite3 "$tmp" "PRAGMA journal_mode=DELETE;" >/dev/null
  rm -f "$tmp-wal" "$tmp-shm"
  mv "$tmp" "$backup_dir/statev2-before-fork-$1.sqlite"
  # Each install copies the whole database, so keep only the newest few; the daily job covers older days.
  ls -t "$backup_dir"/statev2-before-fork-*.sqlite | tail -n +6 | while IFS= read -r old; do
    rm -f "$old"
  done
}

swap_bundle() {
  # $1 staged bundle. Renames are atomic, so a refused move leaves the installed app whole. Moving
  # the old bundle aside instead of rewriting it lets processes of the old build, such as the
  # provider keeper holding agents, keep running from the files they opened.
  local replaced="$out/replaced"
  rm -rf "$replaced"
  mkdir -p "$replaced"
  if [ -e "$dest" ] && ! mv "$dest" "$replaced/"; then
    echo "Could not move the installed $app_name aside."
    return 1
  fi
  if ! mv "$1" "$dest"; then
    mv "$replaced/${app_name}.app" "$dest" || true
    echo "Could not move the new build into /Applications."
    return 1
  fi
  rm -rf "$replaced" || true
}

install_extension() {
  # $1 staged bundle. Chrome loads the T3 extension unpacked from here and reloads it once it
  # reconnects, so it changes only with the build that speaks to it.
  local extension
  extension="$(dirname "$1")/chrome-extension"
  [ -d "$extension" ] || return 0
  mkdir -p "$HOME/.t3/chrome-extension"
  rsync -a --delete "$extension/" "$HOME/.t3/chrome-extension/"
}

prepare_step() {
  export PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
  mkdir -p -m 700 "$deploy_dir"
  find "$deploy_dir" -name 'result-*' -mtime +1 -delete
}

apply() {
  # $1 staged bundle, $2 request id, $3 pid of the app to wait for (0: not running, don't reopen).
  local bundle="$1" id="$2" pid="$3" version message waited=0
  prepare_step
  version="$(bundle_version "$bundle")"
  echo "$(date '+%F %T') installing $version ($id)"
  if [ "$pid" != 0 ]; then
    while kill -0 "$pid" 2>/dev/null || running; do
      if [ "$waited" -ge 120 ]; then
        finish "$id" error "$app_name did not quit."
        return 1
      fi
      sleep 0.5
      waited=$((waited + 1))
    done
  fi
  # A request the quitting server never read must not hand over a later, unrelated quit.
  rm -f "$hot_swap_marker"
  backup_database "$version"
  if ! message="$(swap_bundle "$bundle")"; then
    [ "$pid" = 0 ] || open "$dest"
    finish "$id" error "$message"
    return 1
  fi
  install_extension "$bundle" || echo "Could not copy the Chrome extension."
  [ "$pid" = 0 ] || open "$dest"
  finish "$id" ok "Installed $version."
}

swap() {
  # $1 staged bundle, $2 request id. The running app reports the result once its new window is up.
  local bundle="$1" id="$2" version
  prepare_step
  version="$(bundle_version "$bundle")"
  echo "$(date '+%F %T') swapping in $version under the running app ($id)"
  backup_database "$version"
  # The running app serves the new build's assets from here.
  mv "$(dirname "$bundle")/client" "$deploy_dir/app-$id"
  swap_bundle "$bundle"
  install_extension "$bundle" || echo "Could not copy the Chrome extension."
}

brand() {
  # $1 bundle: give it the installed app's identity and signature. The packaging hook brands the
  # copy it runs as well (scripts/prepare-server-compile-cache.cjs).
  local plist="$1/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.t3tools.t3code.fork" "$plist"
  # Leave CFBundleName alone: Electron finds "<CFBundleName> Helper.app" at startup and aborts if it is missing.
  /usr/libexec/PlistBuddy -c "Delete :CFBundleDisplayName" "$plist" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $app_name" "$plist"
  bash "$repo/scripts/fork-sign.sh" "$1"
}

extract_client() {
  # $1 bundle, $2 destination: the web client inside the bundle's app.asar, as plain files.
  (cd "$repo/scripts" && node --input-type=module -e '
    import * as asar from "@electron/asar";
    import * as fs from "node:fs";
    import * as path from "node:path";
    const [archive, destination] = process.argv.slice(1);
    const prefix = "apps/server/dist/client/";
    for (const entry of asar.listPackage(archive, { isPack: false })) {
      const name = entry.slice(1);
      if (!name.startsWith(prefix)) continue;
      const stat = asar.statFile(archive, name, false);
      if ("files" in stat || "link" in stat) continue;
      const target = path.join(destination, name.slice(prefix.length));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, asar.extractFile(archive, name));
    }
  ' "$1/Contents/Resources/app.asar" "$2")
}

case "${1:-}" in
  apply | swap | brand)
    step="$1"
    shift
    "$step" "$@"
    exit
    ;;
  # Accepted from when the handover was opt-in.
  "" | --hot) stage_dir="" ;;
  --stage)
    stage_dir="${2:?usage: $0 --stage <dir>}"
    ;;
  *)
    echo "usage: $0 [--stage <dir>]" >&2
    exit 64
    ;;
esac

bash "$repo/scripts/fork-move-migrations.sh"
commit="$(git -C "$repo" rev-parse HEAD)"
if [ -n "$(git -C "$repo" status --porcelain)" ]; then
  commit="$commit-dirty"
fi

base="$(node -p "require('$repo/apps/desktop/package.json').version")"
# A preview version has no update feed, so no updater replaces this build. The next patch keeps it
# ordered after the release it was built from.
build_version="${base%.*}.$((${base##*.} + 1))-preview.$(date +%Y%m%d).$(date +%H%M)"

monitor="$repo/native/resource-monitor/target/aarch64-apple-darwin/release/t3-resource-monitor"
reuse_monitor=0
if ! command -v cargo >/dev/null 2>&1; then
  # Without Rust, reuse the official app's resource monitor binary.
  mkdir -p "$(dirname "$monitor")"
  cp "$official/Contents/Resources/resource-monitor/t3-resource-monitor" "$monitor"
  reuse_monitor=1
fi

rm -rf "$out"
(cd "$repo" && T3CODE_FORK_APP_NAME="$app_name" \
  T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=$reuse_monitor node scripts/build-desktop-artifact.ts \
  --platform mac --target dir --arch arm64 --build-version "$build_version" --output-dir "$out")
built="$(ls -d "$out"/mac-arm64/*.app | head -1)"
# What a running app keeps across a warm install: Electron and the desktop main process bundle,
# with the build version a bundled package.json compiles into it masked.
shell="$(
  {
    /usr/libexec/PlistBuddy -c "Print :CFBundleVersion" \
      "$built/Contents/Frameworks/Electron Framework.framework/Resources/Info.plist"
    cd "$repo/apps/desktop/dist-electron"
    find . -type f ! -name '*.map' | LC_ALL=C sort | while read -r file; do
      echo "$file"
      sed -E 's/[0-9]+\.[0-9]+\.[0-9]+-preview\.[0-9]{8}\.[0-9]{4}/@BUILD_VERSION@/g' "$file"
    done
  } | shasum -a 256 | cut -c1-16
)"

# Replacing or re-signing a running app breaks it, so prepare the new bundle beside the build and
# swap it in once the app has quit.
staged="$out/staged/${app_name}.app"
rm -rf "$out/staged"
mkdir -p "$out/staged"
ditto "$built" "$staged"
plist="$staged/Contents/Info.plist"
# scripts/fork-deploy.sh skips commits the installed build already contains.
/usr/libexec/PlistBuddy -c "Add :T3ForkCommit string $commit" "$plist"
# A running app with the same shell installs this build without quitting.
/usr/libexec/PlistBuddy -c "Add :T3ForkShell string $shell" "$plist"
# The checkout whose origin/main the app's updater follows (the main checkout, not a worktree).
source_repo="$(dirname "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)")"
/usr/libexec/PlistBuddy -c "Add :T3ForkSource string $source_repo" "$plist"
brand "$staged"

(cd "$repo/apps/chrome-extension" && vp build)
ditto "$repo/apps/chrome-extension/dist" "$out/staged/chrome-extension"

if [ -n "$stage_dir" ]; then
  extract_client "$staged" "$out/staged/client"
  rm -rf "$stage_dir"
  mkdir -p "$(dirname "$stage_dir")"
  mv "$out/staged" "$stage_dir"
  printf '{"commit":%s,"version":%s,"shell":%s,"helper":%s}\n' "$(json_string "$commit")" \
    "$(json_string "$build_version")" "$(json_string "$shell")" \
    "$(json_string "$repo/scripts/fork-desktop-install.sh")" >"$stage_dir/build.json"
  echo "Staged $build_version ($commit) in $stage_dir."
  exit
fi

id="$(date +%Y%m%d%H%M%S)-$$"
mkdir -p -m 700 "$deploy_dir"
if ! running; then
  apply "$staged" "$id" 0
  rm -f "$deploy_dir/result-$id"
  exit
fi

app_pid="$(pgrep -f "$app_process\$" | head -1 || true)"
if [ -z "$app_pid" ]; then
  echo "$app_name is shutting down; run this again once it has quit." >&2
  exit 1
fi
if [ "$(app_file_field pid)" = "$app_pid" ]; then
  echo "Built $build_version. $app_name installs it and hands its running turns over..."
  # Served by an app that installs the build without quitting.
  extract_client "$staged" "$out/staged/client"
  request="$deploy_dir/request.json"
  printf '{"id":%s,"helper":%s,"bundle":%s,"version":%s,"shell":%s}\n' "$(json_string "$id")" \
    "$(json_string "$repo/scripts/fork-desktop-install.sh")" "$(json_string "$staged")" \
    "$(json_string "$build_version")" "$(json_string "$shell")" >"$request.pending"
  mv "$request.pending" "$request"
  for _ in $(seq 20); do
    [ -e "$request" ] || break
    sleep 0.5
  done
  if [ -e "$request" ]; then
    rm -f "$request"
    echo "$app_name did not pick up the install request." >&2
    exit 1
  fi
else
  # A build from before install requests: quit it from here and install detached, so the install
  # finishes even if this script dies with the agent turn that ran it.
  echo "Built $build_version. Quitting $app_name, which hands its running turns over..."
  trap 'rm -f "$hot_swap_marker"' EXIT
  mkdir -p -m 700 "$(dirname "$hot_swap_marker")"
  echo "$(($(date +%s) * 1000 + 120000))" >"$hot_swap_marker"
  perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or die' \
    /bin/bash "$repo/scripts/fork-desktop-install.sh" apply "$staged" "$id" "$app_pid" \
    </dev/null >>"$state/logs/fork-deploy.log" 2>&1 &
  trap - EXIT
  # The desktop quits on SIGTERM as it does from the menu.
  kill -TERM "$app_pid"
fi

result="$deploy_dir/result-$id"
for _ in $(seq 600); do
  [ -e "$result" ] && break
  sleep 0.5
done
if [ ! -e "$result" ]; then
  echo "No install result after 5 minutes; see $state/logs/fork-deploy.log." >&2
  exit 1
fi
read -r status message <"$result"
rm -f "$result"
echo "$message"
[ "$status" = ok ] || exit 1
# A warm install keeps the app's process; a restart brings a new one. Either reports the version.
for _ in $(seq 240); do
  pid="$(app_file_field pid)"
  if [ "$(app_file_field version)" = "$build_version" ] && kill -0 "$pid" 2>/dev/null; then
    echo "$app_name $build_version is running."
    exit 0
  fi
  sleep 0.5
done
echo "$app_name $build_version was installed but has not started yet." >&2
