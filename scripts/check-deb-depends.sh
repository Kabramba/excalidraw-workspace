#!/usr/bin/env bash
# Verifies that every shared library the packaged ELF binaries link against is
# provided by a package listed in the .deb's Depends (docs/PLAN.md §13.2).
set -euo pipefail
DEB=${1:?usage: check-deb-depends.sh <file.deb>}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
dpkg-deb -x "$DEB" "$TMP"
DEPENDS=$(dpkg-deb -f "$DEB" Depends | tr ',|' '\n\n' | sed 's/([^)]*)//g; s/ //g' | sort -u)
BUNDLED=$(find "$TMP" -name '*.so*' -printf '%f\n' | sort -u)
fail=0
while read -r lib; do
  [ -z "$lib" ] && continue
  if grep -qx "$lib" <<<"$BUNDLED"; then continue; fi
  pkg=$(dpkg -S "*/$lib" 2>/dev/null | grep -v ':i386' | head -1 | cut -d: -f1 || true)
  if [ -z "$pkg" ]; then echo "?? $lib: no installed package provides it"; fail=1; continue; fi
  if grep -qx "$pkg" <<<"$DEPENDS" || grep -qx "${pkg%t64}" <<<"$DEPENDS"; then
    echo "ok $lib -> $pkg"
  else
    echo "MISSING $lib -> $pkg (not in Depends)"; fail=1
  fi
done < <(find "$TMP" -type f \( -perm -u+x -o -name '*.so*' \) -exec sh -c 'file -b "$1" | grep -q ELF && readelf -d "$1"' _ {} \; 2>/dev/null \
          | sed -n 's/.*(NEEDED).*\[\(.*\)\]/\1/p' | sort -u)
exit $fail
