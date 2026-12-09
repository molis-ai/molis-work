#!/bin/sh
# Run from the checked-out repository. Open PR metadata is a JSON-lines file.
set -eu
tools=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo=$(git rev-parse --show-toplevel)
roadmap="$repo/specs/post-anticorruption-roadmap"
revision=$(git rev-parse HEAD)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$2"
python3 -IB "$tools/build_data.py" "$tools" "$roadmap/reference" "$scratch/data.json" "$revision"
python3 -IB "$tools/build.py" "$scratch/data.json" "$tools/template.html" "$scratch/index.html" "$roadmap" "$revision" "$1"
cp "$scratch/index.html" "$2/index.html"
