#!/usr/bin/env bash
# End-to-end test of the KBOB update path: the built app (run `next build` first) with a throwaway
# file store, against the live KBOB site, driven by scripts/kbob-gh.sh exactly as the daily
# workflow drives production. Needs curl and jq. Nothing touches production.
set -euo pipefail
cd "$(dirname "$0")/.."

port="${PORT:-3123}"
store=$(mktemp -d)
outputs=$(mktemp)
log=$(mktemp)
export KBOB_API="http://127.0.0.1:$port"
CRON_SECRET="cron-$(openssl rand -hex 16)"
ADMIN_KEY="admin-$(openssl rand -hex 16)"
export CRON_SECRET ADMIN_KEY
export GITHUB_OUTPUT="$outputs"

KBOB_STORE_DIR="$store" ADMIN_API_KEYS="$ADMIN_KEY" npx next start -p "$port" >"$log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true; rm -rf "$store" "$outputs" "$log"' EXIT

fail() { echo "FAIL: $*" >&2; echo "--- server log" >&2; tail -40 "$log" >&2; exit 1; }
pass() { echo "ok: $*"; }
output() { grep "^$1=" "$outputs" | tail -1 | cut -d= -f2-; }
api() { curl -sS "$KBOB_API$1" "${@:2}"; }

up() { [[ $(curl -s -o /dev/null -w '%{http_code}' "$KBOB_API/api/kbob/versions") != 000 ]]; }
for _ in $(seq 60); do up && break; sleep 1; done
up || fail "server did not start"

# Refusals first: wrong secrets get nothing done.
CRON_SECRET=wrong scripts/kbob-gh.sh check 2>/dev/null && fail "check ran with a wrong cron secret"
pass "check refuses a wrong cron secret"

# 1. The daily check stores KBOB's newest file as pending.
scripts/kbob-gh.sh check
[[ $(output status) == new-version ]] || fail "first check said '$(output status)', expected new-version"
record=$(output record)
label=${record%%-*}
pass "check stored $record as pending"
api /api/kbob/versions | jq -e '.success != false and .currentVersion == null' >/dev/null || fail "a pending record is served"
pass "nothing is served before approval"

# 2. The approval job publishes exactly that record.
ADMIN_KEY=wrong scripts/kbob-gh.sh approve "$record" 2>/dev/null && fail "approve ran with a wrong admin key"
pass "approve refuses a wrong admin key"
scripts/kbob-gh.sh approve "$record"
versions=$(api /api/kbob/versions)
[[ $(jq -r .currentVersion <<<"$versions") == "$label" ]] || fail "current is not $label: $versions"
count=$(jq -r --arg l "$label" '.versions[] | select(.version == $l) | .materialsCount' <<<"$versions")
(( count >= 200 )) || fail "only $count materials"
served=$(api "/api/kbob/materials?version=$label" | jq -r '"\(.version) \(.totalMaterials)"')
[[ $served == "$label $count" ]] || fail "materials endpoint serves '$served', expected '$label $count'"
pass "approve made $label current; the public materials endpoint serves its $count materials"

# 3. The next day's check has nothing to ask, and a second approval of the same record is refused.
scripts/kbob-gh.sh check
[[ $(output status) == up-to-date ]] || fail "second check said '$(output status)'"
pass "next check is up-to-date, so the approve job would not run"
scripts/kbob-gh.sh approve "$record" 2>/dev/null && fail "approved the same record twice"
pass "a second approval of $record is refused"

# 4. Reject: an older release ingested by hand is offered by the next check, rejected by record id,
#    and stays unpublished.
older_label=$(KBOB_STORE_DIR="$store" npm run -s kbob -- publications | jq -r '.[1].version // empty') || fail "could not list KBOB publications"
[[ -n $older_label ]] || fail "KBOB lists fewer than two publications"
older=$(api /api/kbob/ingest -X POST -H "Authorization: Bearer $ADMIN_KEY" -H "Content-Type: application/json" \
  --data "{\"version\":\"$older_label\"}" | jq -r .record.id)
[[ $older == "$older_label"-* ]] || fail "could not ingest $older_label: $older"
scripts/kbob-gh.sh check
[[ $(output record) == "$older" && $(output needs_approval) == true ]] || fail "check did not offer the backfill $older"
pass "check offers the pending backfill $older"
scripts/kbob-gh.sh reject "$older"
scripts/kbob-gh.sh reject "$older" 2>/dev/null && fail "rejected the same record twice"
[[ $(api /api/kbob/versions | jq -r .currentVersion) == "$label" ]] || fail "reject moved current"
[[ $(api "/api/kbob/materials?version=$older_label" -o /dev/null -w '%{http_code}') == 404 ]] || fail "rejected $older_label is served"
pass "reject of $older keeps it unpublished and current on $label"

echo "All end-to-end checks passed against live KBOB."
