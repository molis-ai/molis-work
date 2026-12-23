#!/bin/sh
# Run from the checked-out repository.
# $1: open PRs into main, $2: output directory, $3: PRs merged into main (JSON lines with number),
# $4 (optional): post-cutoff merged PRs with body/mergedAt for delivery receipt settlement.
set -eu
tools=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo=$(git rev-parse --show-toplevel)
roadmap="$repo/specs/post-anticorruption-roadmap"
revision=$(git rev-parse HEAD)
receipts="${4:-}"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$2"
python3 -IB "$tools/build_data.py" "$tools" "$roadmap/reference" "$scratch/data.json" "$revision"
if [ -n "$receipts" ]; then
  python3 -IB "$tools/build.py" "$scratch/data.json" "$tools/template.html" "$scratch/index.html" "$roadmap" "$revision" "$1" "$3" "$receipts"
else
  python3 -IB "$tools/build.py" "$scratch/data.json" "$tools/template.html" "$scratch/index.html" "$roadmap" "$revision" "$1" "$3"
fi
cp "$scratch/index.html" "$2/index.html"
cp "$scratch/status.json" "$2/status.json"
