#!/bin/sh
# Generate synthetic API payloads with the real Go producers and validate them
# with the dashboard's runtime validator. No host data is collected.
set -eu
repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
fixture_dir=$(mktemp -d)
trap 'rm -rf "$fixture_dir"' EXIT HUP INT TERM
cd "$repo_root/api"
SERVER_STATUS_CONTRACT_DIR="$fixture_dir" "${GO:-go}" test -count=1 -run '^TestFrontendContractFixtures$' ./collector
SERVER_STATUS_CONTRACT_DIR="$fixture_dir" "${GO:-go}" test -count=1 -run '^TestSettingsAPI$' .
validate="$repo_root/app/scripts/validate-telemetry.mjs"
for fixture in "$fixture_dir"/telemetry-*.json; do
    "${NODE:-node}" "$validate" "$fixture" telemetry
done
"${NODE:-node}" "$validate" "$fixture_dir/history.json" history
for fixture in "$fixture_dir"/settings-*.json; do
    "${NODE:-node}" "$validate" "$fixture" settings
done
