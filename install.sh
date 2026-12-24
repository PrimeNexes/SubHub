#!/bin/sh
# SubHub installer for macOS and Linux:
#   curl -fsSL https://raw.githubusercontent.com/PrimeNexes/SubHub/main/install.sh | sh
# Gets the repo (or uses this checkout), puts `subhub` on PATH and finds your AI accounts. It connects no agent on its own: it lists the
# ones it finds, and you pick with `subhub connect <agent>`. To do it in one go: … | SUBHUB_CONNECT=claude,codex sh   (or all)
# Windows: irm https://raw.githubusercontent.com/PrimeNexes/SubHub/main/install.ps1 | iex
set -e
command -v node >/dev/null 2>&1 || { echo "SubHub needs Node.js 18 or newer: https://nodejs.org" >&2; exit 1; }
REPO=${SUBHUB_GIT:-https://github.com/PrimeNexes/SubHub.git}
here=; case $0 in */install.sh|install.sh) here=$(cd "$(dirname "$0")" 2>/dev/null && pwd -P) ;; esac   # piped into sh: download
if [ -n "$here" ] && [ -f "$here/plugins/subhub/bin/subhub.mjs" ]; then src=$here
else
  src="$HOME/.subhub/src"
  if [ -d "$src/.git" ]; then git -C "$src" pull -q --ff-only
  elif command -v git >/dev/null 2>&1; then rm -rf "$src"; git clone -q --depth 1 "$REPO" "$src"
  else rm -rf "$src"; mkdir -p "$src"; curl -fsSL https://codeload.github.com/PrimeNexes/SubHub/tar.gz/refs/heads/main | tar -xz -C "$src" --strip-components 1; fi
fi
exec node "$src/plugins/subhub/bin/subhub.mjs" install
