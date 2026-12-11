#!/bin/sh
set -eu
root="$HOME/.tengubox"
if [ -n "${1:-}" ]; then
  node "$1" install
else
  base='https://github.com/KROU4/tengubox/releases/download/v0.1.0'
  umask 077
  mkdir -p "$root"
  stage=$(mktemp -d "$root/download.XXXXXXXX")
  trap 'rm -f "$stage/tengubox.cjs" "$stage/SHA256SUMS"; rmdir "$stage"' EXIT
  curl -fsSL "$base/tengubox.cjs" -o "$stage/tengubox.cjs"
  curl -fsSL "$base/SHA256SUMS" -o "$stage/SHA256SUMS"
  expected=$(awk '$2=="tengubox.cjs"{print $1}' "$stage/SHA256SUMS")
  if command -v sha256sum >/dev/null; then
    actual=$(sha256sum "$stage/tengubox.cjs")
  else
    actual=$(shasum -a 256 "$stage/tengubox.cjs")
  fi
  [ "${actual%% *}" = "$expected" ] || { echo 'Checksum mismatch' >&2; exit 1; }
  node "$stage/tengubox.cjs" install
fi
"$root/bin/tengubox" --version
