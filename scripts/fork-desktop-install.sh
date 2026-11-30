#!/bin/bash
# Builds this checkout's desktop app and installs it as "T3 Code (Fork)" beside the official app.
# Both apps use ~/.t3/userdata and the same Electron profile, so only one can run at a time:
# quit one before opening the other.
#   --hot  quit the running Fork app itself, hand its running ACP, Codex, and Claude turns to the
#          new build, and open the new build (see docs/internals/07_server-updates.md). Without it,
#          the script waits for you to quit the app, and running turns restart cold.
set -euo pipefail

hot=0
for arg in "$@"; do
  case "$arg" in
    --hot) hot=1 ;;
    *) echo "usage: $0 [--hot]" >&2; exit 64 ;;
  esac
done

repo="$(cd "$(dirname "$0")/.." && pwd)"
app_name="T3 Code (Fork)"
bundle_id="com.t3tools.t3code.fork"
dest="/Applications/${app_name}.app"
official="/Applications/T3 Code (Beta).app"
out="$repo/.t3/fork-desktop-build"
backup_dir="$HOME/.t3/backups"

bash "$repo/scripts/fork-move-migrations.sh"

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
(cd "$repo" && T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=$reuse_monitor node scripts/build-desktop-artifact.ts \
  --platform mac --target dir --arch arm64 --build-version "$build_version" --output-dir "$out")
built="$(ls -d "$out"/mac-arm64/*.app | head -1)"

# Replacing or re-signing a running app breaks it, so prepare the new bundle beside the build and
# swap it in once the app has quit.
staged="$out/staged/${app_name}.app"
rm -rf "$out/staged"
mkdir -p "$out/staged"
ditto "$built" "$staged"
plist="$staged/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $bundle_id" "$plist"
# Leave CFBundleName alone: Electron finds "<CFBundleName> Helper.app" at startup and aborts if it is missing.
/usr/libexec/PlistBuddy -c "Delete :CFBundleDisplayName" "$plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $app_name" "$plist"
bash "$repo/scripts/fork-sign.sh" "$staged"

# Only the app and its backend count. The provider keeper and kept agents' helpers run the same
# binary and stay up until the reopened app adopts them, so waiting on them stalls a hot swap.
running() {
  pgrep -qf '^/Applications/T3 Code \(Fork\)\.app/Contents/MacOS/[^/]+($| .*/apps/server/dist/bin\.mjs --bootstrap-fd)'
}
reopen=0
hot_swap_marker="$HOME/.t3/userdata/provider-keeper/hot-swap"
if [ "$hot" = 1 ] && running; then
  # The quitting server reads this request and leaves its running agent turns to the next server.
  # A request it never read must not hand over a later, unrelated quit.
  trap 'rm -f "$hot_swap_marker"' EXIT
  mkdir -p -m 700 "$(dirname "$hot_swap_marker")"
  echo "$(( $(date +%s) * 1000 + 120000 ))" > "$hot_swap_marker"
  echo "Built. Quitting $app_name and handing its running turns to the new build..."
  osascript -e "tell application id \"$bundle_id\" to quit"
  reopen=1
fi
while running; do
  if [ "$hot" = 1 ]; then
    sleep 0.5
  else
    echo "Built. Quit $app_name to finish installing..."
    sleep 3
  fi
done

# The fork applies newer migrations to the shared database; keep a copy from before this build.
db="$HOME/.t3/userdata/statev2.sqlite"
if [ -f "$db" ]; then
  mkdir -p "$backup_dir"
  tmp="$backup_dir/.partial.sqlite"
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
  mv "$tmp" "$backup_dir/statev2-before-fork-$build_version.sqlite"
fi

# Removing first gives every file a new inode, so processes of the old build (such as the provider
# keeper holding agents) keep running from the files they opened.
rm -rf "$dest"
mv "$staged" "$dest"

echo "Installed $dest ($build_version)."
if [ "$reopen" = 1 ]; then
  open "$dest"
fi
