#!/usr/bin/env bash
# End-to-end verification of the .deb (docs/PLAN.md §13.5). Run as root in a
# disposable VM: it installs, smoke-tests as a non-root user and purges.
set -euo pipefail
cd "$(dirname "$0")/.."
DEB=${1:-$(ls out/make/deb/x64/excalidraw-workspace_*_amd64.deb | tail -1)}
SHOTS=docs/screenshots
USER_NAME=${SMOKE_USER:-exwsmoke}
step() { printf '\n==> %s\n' "$*"; }
fail() { echo "FAIL: $*"; exit 1; }

step "Package metadata ($DEB)"
dpkg-deb -I "$DEB"

step "File list checks"
LIST=$(dpkg -c "$DEB")
grep -q -- '-rwsr-xr-x root/root .*usr/lib/excalidraw-workspace/chrome-sandbox$' <<<"$LIST" || fail "chrome-sandbox is not 4755 root:root"
if awk '$1 ~ /^-.......w./' <<<"$LIST" | grep -q .; then awk '$1 ~ /^-.......w./' <<<"$LIST"; fail "world-writable files"; fi
for f in usr/bin/excalidraw-workspace usr/share/applications/excalidraw-workspace.desktop \
  usr/share/mime/packages/excalidraw-workspace.xml usr/share/doc/excalidraw-workspace/copyright \
  usr/share/doc/excalidraw-workspace/THIRD_PARTY_NOTICES usr/share/icons/hicolor/scalable/apps/excalidraw-workspace.svg \
  usr/share/icons/hicolor/256x256/apps/excalidraw-workspace.png; do
  grep -q "\./$f" <<<"$LIST" || fail "missing $f"
done
echo "ok: sandbox helper mode, no world-writable files, all expected files present"

step "Depends covers every linked library"
bash scripts/check-deb-depends.sh "$DEB"

step "lintian"
if command -v lintian >/dev/null; then
  lintian --info --display-info --allow-root "$DEB" | tee /tmp/exw-lintian.txt || true
  if grep -q '^E:' /tmp/exw-lintian.txt; then fail "lintian errors"; fi
else
  echo "lintian not installed (apt install lintian)"
fi

step "Install with apt"
apt-get install -y "./$DEB" >/tmp/exw-apt.txt 2>&1 || { cat /tmp/exw-apt.txt; fail "apt install"; }
tail -3 /tmp/exw-apt.txt
stat -c '%a %U:%G %n' /usr/lib/excalidraw-workspace/chrome-sandbox
[ "$(stat -c '%a %U' /usr/lib/excalidraw-workspace/chrome-sandbox)" = "4755 root" ] || fail "installed chrome-sandbox mode"
desktop-file-validate /usr/share/applications/excalidraw-workspace.desktop || fail "desktop file invalid"
echo "ok: desktop file valid"
[ -f /usr/share/mime/application/vnd.excalidraw+json.xml ] || fail "mime database not updated"
FIX=$(mktemp -d)/sample.excalidraw
cp tests/fixtures/basic.excalidraw "$FIX"
MT=$(xdg-mime query filetype "$FIX" 2>/dev/null || true)
echo "xdg-mime filetype: $MT"; [ "$MT" = "application/vnd.excalidraw+json" ] || fail "mime type"
DEF=$(XDG_DATA_DIRS=/usr/share xdg-mime query default application/vnd.excalidraw+json 2>/dev/null || true)
echo "xdg-mime default: $DEF"; [ "$DEF" = "excalidraw-workspace.desktop" ] || fail "default handler"

step "Smoke test as non-root user '$USER_NAME' (sandbox ON)"
id "$USER_NAME" >/dev/null 2>&1 || useradd -m -s /bin/bash "$USER_NAME"
SMOKE_DIR=$(runuser -u "$USER_NAME" -- mktemp -d)
cp tests/fixtures/basic.excalidraw "$SMOKE_DIR/"
chown -R "$USER_NAME" "$SMOKE_DIR"
run_smoke() {
  runuser -u "$USER_NAME" -- env -u NODE_EXTRA_CA_CERTS HOME="/home/$USER_NAME" NODE_PATH="$PWD/node_modules" \
    xvfb-run -a --server-args='-screen 0 1400x900x24' \
    node "$PWD/scripts/smoke-installed.mjs" "$SMOKE_DIR/basic.excalidraw" "$SMOKE_DIR/$1" "${@:2}"
}
run_smoke shot-ns.png
cp "$SMOKE_DIR/shot-ns.png" "$SHOTS/installed-smoke.png"

step "Smoke test with the setuid sandbox forced (what Ubuntu 24.04's AppArmor causes)"
run_smoke shot-suid.png --disable-namespace-sandbox

step "Negative control: a non-setuid helper must make Chromium refuse to start"
chmod 0755 /usr/lib/excalidraw-workspace/chrome-sandbox
set +e
OUT=$(runuser -u "$USER_NAME" -- env HOME="/home/$USER_NAME" timeout 20 xvfb-run -a \
  /usr/bin/excalidraw-workspace --disable-namespace-sandbox 2>&1)
set -e
chmod 4755 /usr/lib/excalidraw-workspace/chrome-sandbox
grep -q "SUID sandbox helper binary was found, but is not configured correctly" <<<"$OUT" \
  && echo "ok: refused to start without a setuid helper (so the 4755 helper is what the sandbox uses)" \
  || { echo "$OUT" | tail -5; fail "negative control did not fail as expected"; }

step "Remove and purge"
apt-get remove -y excalidraw-workspace >/dev/null
[ ! -e /usr/share/mime/application/vnd.excalidraw+json.xml ] || fail "mime type still registered after remove"
echo "ok: mime type unregistered"
apt-get purge -y excalidraw-workspace >/dev/null
dpkg -s excalidraw-workspace >/dev/null 2>&1 && fail "still installed" || echo "ok: purged"

echo; echo "ALL DEB CHECKS PASSED"
