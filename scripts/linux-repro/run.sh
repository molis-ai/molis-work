#!/usr/bin/env bash
set -eu

source_checkout=$1
expected_head=$2
shift 2

if [ ! -d repo ]; then
  git clone -q --no-local -- "$source_checkout" repo
fi
cd repo
git fetch -q --force -- "$source_checkout" "$expected_head"
git checkout -q --detach --force "$expected_head"

verify_head() {
  local actual_head
  actual_head=$(git rev-parse --verify HEAD)
  if [ "$actual_head" != "$expected_head" ]; then
    printf 'linux-repro: cannot %s: expected HEAD %s, found %s\n' "$1" "$expected_head" "$actual_head" >&2
    exit 1
  fi
  printf 'linux-repro: %s HEAD %s\n' "$1" "$actual_head"
}

ready=.git/molis-build-ready
if [ ! -s "$ready" ] || [ -n "${REBUILD:-}" ]; then
  : > "$ready"
  verify_head build
  mkdir -p "$HOME/.npm-global"
  npm config set prefix "$HOME/.npm-global" >/dev/null
  npm install --global "$(node -p 'require("./package.json").packageManager')" >/dev/null
  export npm_config_nodedir=/usr/local
  pnpm install --frozen-lockfile >/dev/null
  pnpm build >/dev/null
  verify_head test
  printf '%s\n' "$expected_head" > "$ready"
else
  verify_head test
fi
exec node scripts/run-tests.mjs --jobs 1 "$@"
