#!/usr/bin/env bash
# The steps of .github/workflows/kbob-update.yml. Runs the same way locally:
#
#   KBOB_API=http://localhost:3000 CRON_SECRET=... scripts/kbob-gh.sh check
#   KBOB_API=http://localhost:3000 ADMIN_KEY=...   scripts/kbob-gh.sh approve 9.0-9ae2dfecbbc1
#   KBOB_API=http://localhost:3000 ADMIN_KEY=...   scripts/kbob-gh.sh reject  9.0-9ae2dfecbbc1
#
# `check` writes `status` and `record` to $GITHUB_OUTPUT (stdout locally) and a summary for the
# reviewer to $GITHUB_STEP_SUMMARY (stderr locally). Needs curl and jq.
set -euo pipefail

api="${KBOB_API:-https://www.lcadata.ch}"
output="${GITHUB_OUTPUT:-/dev/stdout}"
summary="${GITHUB_STEP_SUMMARY:-/dev/stderr}"

# call METHOD PATH TOKEN [BODY]: prints the response body; fails on a non-2xx answer.
call() {
  local body status
  body=$(mktemp)
  status=$(curl -sS -o "$body" -w '%{http_code}' --max-time 90 -X "$1" "$api$2" \
    -H "Authorization: Bearer $3" -H "Content-Type: application/json" ${4:+--data "$4"}) || { rm -f "$body"; return 1; }
  cat "$body"
  rm -f "$body"
  if [[ $status != 2* ]]; then
    echo "::error::$1 $2 answered $status" >&2
    return 1
  fi
}

# A record id names one stored file, e.g. 9.0-9ae2dfecbbc1. Anything else is refused before it is sent.
record_id() {
  [[ ${1:-} =~ ^[0-9]+(\.[0-9]+)*-[0-9a-f]{12}$ ]] || { echo "::error::Not a KBOB record id: '${1:-}'" >&2; exit 2; }
  echo "$1"
}

# decide ACTION RECORD: approve or reject one pending record. Retries while another decision holds the lock.
decide() {
  local body res
  body=$(jq -nc --arg a "$1" --arg v "$2" \
    'if $a == "approve" then {action: $a, version: $v, current: "unless-older", onlyPending: true}
     else {action: $a, version: $v, onlyPending: true} end')
  for attempt in 1 2 3 4 5 6; do
    if res=$(call POST /api/kbob/approve-version "${ADMIN_KEY:?ADMIN_KEY is not set}" "$body"); then
      echo "$res"
      return 0
    fi
    jq -e '.error | test("Try again")' <<<"$res" >/dev/null 2>&1 || { echo "$res" >&2; return 1; }
    echo "Another decision is running (attempt $attempt), retrying in 10 s" >&2
    sleep 10
  done
  echo "$res" >&2
  return 1
}

case "${1:-}" in
  check)
    res=$(call GET /api/cron/kbob "${CRON_SECRET:?CRON_SECRET is not set}") || { echo "$res" >&2; exit 1; }
    status=$(jq -r .status <<<"$res")
    record=$(jq -r .record.id <<<"$res")
    { echo "status=$status"; echo "record=$record"; } >>"$output"
    jq -r --arg api "$api" '
      def next:
        {"new-version": "New KBOB release. Approve the **approve** job to publish it and make it current.",
         "source-changed": "KBOB published a different file under a label we already have. Approve the **approve** job to publish it.",
         "awaiting-approval": "Still waiting for approval. Approve the **approve** job, or reject it with the workflow input `reject`.",
         "up-to-date": "Nothing new.",
         "rejected-before": "KBOB still serves a file that was rejected. Nothing to do.",
         "approved-not-current": "KBOB serves an approved file that is not current. Nothing to do."}[.status] // .status;
      "## KBOB \(.record.version): \(.status)\n\n\(next)\n",
      "| | |", "|---|---|",
      "| Record | `\(.record.id)` |",
      "| Published by KBOB | \(.record.publishedAt // "unknown") |",
      "| Materials | \(.record.materialsCount) |",
      "| Warnings | \(.record.warnings) |",
      "| Source file | [xlsx](\(.record.sourceUrl)) |",
      "| API | \($api) |",
      (if .changes then
        "\n### Changes against `\(.changes.against)`\n",
        "\(.changes.added) added, \(.changes.removed) removed, \(.changes.changed) changed\n",
        (.changes.examples[] | "- \(.)")
      else empty end),
      (if (.warnings // []) | length > 0 then
        "\n### Warnings\n",
        (.warnings[:20][] | "- \(.)"),
        (if (.warnings | length) > 20 then "- ... and \((.warnings | length) - 20) more" else empty end)
      else empty end)
    ' <<<"$res" >>"$summary"
    ;;
  approve)
    id=$(record_id "${2:-}")
    res=$(decide approve "$id")
    jq -r '"## Approved `\(.record.id)`\n\n" +
      (if .current and .superseded then "It is now current, though KBOB no longer serves this file under \(.record.version)."
       elif .current then "It is now current."
       elif .superseded then "KBOB no longer serves this file under \(.record.version), so current is unchanged."
       else "Published as an older version; current is unchanged." end)' <<<"$res" >>"$summary"
    ;;
  reject)
    id=$(record_id "${2:-}")
    res=$(decide reject "$id")
    jq -r '"## Rejected `\(.record.id)`\n\nIt will not be proposed again."' <<<"$res" >>"$summary"
    ;;
  *)
    echo "Usage: $0 check | approve <record id> | reject <record id>" >&2
    exit 2
    ;;
esac
