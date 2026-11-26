#!/usr/bin/env bash
# The live tamper demo: a clean install is ALIVE, one stitched line makes it a MONSTER.
#
#   bash cli/scripts/demo.sh                       # interactive: pauses before each step
#   DEMO_NONINTERACTIVE=1 bash cli/scripts/demo.sh # no pauses (CI, recordings)
#   DEPGUARD="depguard" bash cli/scripts/demo.sh   # use another dependency-guard command
#
# Exits 0 only if the clean scan exits 0 (ALIVE) and the scan after tampering exits 1 (MONSTER).
set -euo pipefail

cli_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# The command that runs the scan, and the form shown on screen.
if [ -n "${DEPGUARD:-}" ]; then
  read -r -a depguard <<<"$DEPGUARD"
  shown="$DEPGUARD"
else
  if [ ! -f "$cli_dir/dist/cli.js" ]; then
    echo "demo: $cli_dir/dist/cli.js is missing. Build it first: npm --prefix \"$cli_dir\" ci && npm --prefix \"$cli_dir\" run build" >&2
    exit 2
  fi
  depguard=(node "$cli_dir/dist/cli.js")
  shown="depguard"   # the globally installed command; never npx inside the project under examination
fi

pause() {
  if [ "${DEMO_NONINTERACTIVE:-}" = "1" ] || [ ! -t 0 ]; then return 0; fi
  read -r -s -p "  (press Enter)" _
  printf '\r\033[K'
}

said=""
say() {
  [ -n "$said" ] && echo
  said=1
  printf '# %s\n' "$1"
}
show() { printf '$ %s\n' "$1"; }

workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
cd "$workdir"

say "A throwaway project with one dependency"
show "mkdir depguard-demo && cd depguard-demo"
mkdir depguard-demo && cd depguard-demo
show "npm init -y"
npm init -y >/dev/null
show "npm install is-odd@3.0.1 --no-audit --no-fund"
npm install is-odd@3.0.1 --no-audit --no-fund --no-progress --loglevel=error | sed '/^$/d'
pause

say "Autopsy of a clean install: every body should be ALIVE"
show "$shown scan"
clean=0
"${depguard[@]}" scan || clean=$?
if [ "$clean" -ne 0 ]; then
  echo "demo: the clean install should be ALIVE (exit 0), but the scan exited $clean" >&2
  exit 1
fi
pause

say "Tamper: stitch one line into an installed file"
show "echo '// MALICIOUS: steal env' >> node_modules/is-odd/index.js"
echo '// MALICIOUS: steal env' >>node_modules/is-odd/index.js
pause

say "Autopsy again: the altered body is a MONSTER"
show "$shown scan"
tampered=0
"${depguard[@]}" scan || tampered=$?
show "echo \$?"
echo "$tampered"

if [ "$tampered" -ne 1 ]; then
  echo "demo: the tampered install should be a MONSTER (exit 1), but the scan exited $tampered" >&2
  exit 1
fi
