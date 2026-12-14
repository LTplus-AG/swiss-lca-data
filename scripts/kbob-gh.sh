#!/usr/bin/env bash
# The steps of .github/workflows/kbob-update.yml. Runs the same way locally:
#
#   KBOB_API=http://localhost:3000 CRON_SECRET=... scripts/kbob-gh.sh check
#   KBOB_API=http://localhost:3000 ADMIN_KEY=...   scripts/kbob-gh.sh approve 9.0-9ae2dfecbbc1
#   KBOB_API=http://localhost:3000 ADMIN_KEY=...   scripts/kbob-gh.sh reject  9.0-9ae2dfecbbc1
#   GH_TOKEN=... NOTIFY=@louistrue                 scripts/kbob-gh.sh notify  9.0-9ae2dfecbbc1
#   GH_TOKEN=...                                   scripts/kbob-gh.sh settle  9.0-9ae2dfecbbc1 approved
#
# `check` writes `status`, `record`, `baseline` and `needs_approval` to $GITHUB_OUTPUT (stdout locally) and a
# summary for the reviewer to $GITHUB_STEP_SUMMARY (stderr locally). `approve` sends $BASELINE, when set, so
# the API refuses if current changed since the check ("" means nothing was current).
# `notify` opens (or comments on) an issue that mentions $NOTIFY, so reviewers get an email even for runs
# GitHub counts as their own; `settle` closes it. Needs curl and jq; notify and settle need gh.
set -euo pipefail

api="${KBOB_API:-https://www.lcadata.ch}"
while [[ $api == */ ]]; do api=${api%/}; done
output="${GITHUB_OUTPUT:-/dev/stdout}"
summary="${GITHUB_STEP_SUMMARY:-/dev/stderr}"

# error MESSAGE: a GitHub error annotation. Escaped, so a value in it cannot start another workflow command.
error() {
  local m=${1//'%'/%25}
  m=${m//$'\r'/%0D}
  echo "::error::${m//$'\n'/%0A}" >&2
}

# call METHOD PATH TOKEN [BODY]: prints the response body; fails on a non-2xx answer.
# The token goes to curl on stdin, so it never shows in the process list.
call() {
  local body status token=${3//\\/\\\\}
  token=${token//\"/\\\"}
  body=$(mktemp)
  status=$(printf 'header = "Authorization: Bearer %s"\n' "$token" |
    curl -sS -K - -o "$body" -w '%{http_code}' --max-time 90 -X "$1" "$api$2" \
      -H "Content-Type: application/json" ${4:+--data "$4"}) || { rm -f "$body"; return 1; }
  cat "$body"
  rm -f "$body"
  if [[ $status != 2* ]]; then
    error "$1 $2 answered $status"
    return 1
  fi
}

# issue_for RECORD: the numbers of the open approval issues for RECORD, one per line. Pages through
# every open issue rather than searching: the search index lags, and a miss would open a duplicate.
issue_for() {
  gh api --paginate "repos/{owner}/{repo}/issues?state=open&per_page=100" \
    --jq ".[] | select(.pull_request == null and .title == \"KBOB $1 waits for approval\") | .number"
}

# A record id names one stored file, e.g. 9.0-9ae2dfecbbc1 or 9.0-9ae2dfecbbc1-r2 (a later parser revision).
# Anything else is refused before it is sent.
record_id() {
  [[ ${1:-} =~ ^[0-9]+(\.[0-9]+)*-[0-9a-f]{12}(-r[0-9]+)?$ ]] || { error "Not a KBOB record id: '${1:-}'"; exit 2; }
  echo "$1"
}

# decide ACTION RECORD: approve or reject one pending record. A refusal (busy, KBOB down, current
# changed since the check) fails the job with the API's message; re-run it from GitHub.
decide() {
  local body res
  body=$(jq -nc --arg a "$1" --arg v "$2" '{action: $a, version: $v, onlyPending: true} + (if $a == "approve" then {current: "unless-older"} else {} end)')
  if [[ $1 == approve && -n ${BASELINE+set} ]]; then
    [[ -z $BASELINE ]] || record_id "$BASELINE" >/dev/null
    body=$(jq -c --arg b "$BASELINE" '. + {expectCurrent: (if $b == "" then null else $b end)}' <<<"$body")
  fi
  res=$(call POST /api/kbob/approve-version "${ADMIN_KEY:?ADMIN_KEY is not set}" "$body") || { echo "$res" >&2; return 1; }
  echo "$res"
}

case "${1:-}" in
  check)
    res=$(call GET /api/cron/kbob "${CRON_SECRET:?CRON_SECRET is not set}") || { echo "$res" >&2; exit 1; }
    status=$(jq -r .status <<<"$res")
    record=$(jq -r .record.id <<<"$res")
    baseline=$(jq -r '.baseline // ""' <<<"$res")
    needs_approval=$(jq -r '.record.status == "pending"' <<<"$res")
    { echo "status=$status"; echo "record=$record"; echo "baseline=$baseline"; echo "needs_approval=$needs_approval"; } >>"$output"
    # KBOB's text (warnings, material names, the file URL) is untrusted. Text goes in a one-line, capped
    # code span, where GFM renders no links, autolinks, images, HTML, math or callouts.
    jq -r --arg api "$api" '
      def code: tostring | gsub("[\\r\\n\\t]+"; " ") | .[0:300] | gsub("`"; "\u0027") | "`\(.)`";
      def url: tostring | gsub("[\\r\\n\\t ]"; "") | gsub("\\("; "%28") | gsub("\\)"; "%29") | gsub("\\|"; "%7C")
        | gsub("<"; "%3C") | gsub(">"; "%3E") | gsub("\\["; "%5B") | gsub("\\]"; "%5D") | gsub("`"; "%60") | gsub("\""; "%22");
      def next:
        {"new-version": "New KBOB release. Approve the **approve** job to publish it and make it current.",
         "source-changed": "KBOB published a different file under a label we already have, or a parser fix re-read the same file (the record id ends in -r<n>). Approve the **approve** job to publish it.",
         "awaiting-approval": "Still waiting for approval. Approve the **approve** job, or reject it with the workflow input `reject`.",
         "up-to-date": "Nothing new.",
         "rejected-before": "KBOB still serves a file that was rejected. Nothing to do.",
         "approved-not-current": "KBOB serves an approved file that is not current. Nothing to do."}[.status] // .status;
      "## KBOB \(.record.version): \(.status)\n\n\(next)\n",
      "| | |", "|---|---|",
      "| Record | `\(.record.id)` |",
      "| Published by KBOB | \(.record.publishedAt // "" | tostring | gsub("[^0-9-]"; "") | .[0:10] | if . == "" then "unknown" else . end) |",
      "| Materials | \(.record.materialsCount) |",
      "| Warnings | \(.record.warnings) |",
      "| Source file | [xlsx](\(.record.sourceUrl | url)) |",
      "| API | \($api) |",
      (if .changes then
        "\n### Changes against `\(.changes.against)`\n",
        "\(.changes.added) added, \(.changes.removed) removed, \(.changes.changed) changed\n",
        (.changes.examples[] | "- \(code)")
      else empty end),
      (if (.warnings // []) | length > 0 then
        "\n### Warnings\n",
        (.warnings[:20][] | "- \(code)"),
        (if (.warnings | length) > 20 then "- ... and \((.warnings | length) - 20) more" else empty end)
      else empty end)
    ' <<<"$res" >>"$summary"
    ;;
  approve)
    id=$(record_id "${2:-}")
    res=$(decide approve "$id")
    jq -r '(if .replaced then "KBOB no longer serves this file under \(.record.version)"
            else "another approved file answers for \(.record.version)" end) as $why |
      "## Approved `\(.record.id)`\n\n" +
      (if .superseded | not then (if .current then "It is now current." else "Published as an older version; current is unchanged." end)
       elif .current then "It is now current, though \($why)."
       else "Published, but \($why); current is unchanged." end)' <<<"$res" >>"$summary"
    ;;
  reject)
    id=$(record_id "${2:-}")
    res=$(decide reject "$id")
    jq -r '"## Rejected `\(.record.id)`\n\nIt will not be proposed again."' <<<"$res" >>"$summary"
    ;;
  notify)
    id=$(record_id "${2:-}")
    [[ ${NOTIFY:-} =~ ^@[A-Za-z0-9-]+(/[A-Za-z0-9._-]+)?(\ @[A-Za-z0-9-]+(/[A-Za-z0-9._-]+)?)*$ ]] || { error "NOTIFY must be @user or @org/team names: '${NOTIFY:-}'"; exit 2; }
    run="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-}"
    body="$NOTIFY KBOB record \`$id\` waits for approval. To publish it, approve the **approve** job in [this run]($run); its summary shows what changes. To drop it for good, run the workflow with \`reject\` set to \`$id\`."
    open=$(issue_for "$id") # a failed lookup stops here rather than opening a duplicate
    if [[ -n $open ]]; then
      gh issue comment "${open%%$'\n'*}" --body "Still waiting. $body" >/dev/null
    else
      gh issue create --title "KBOB $id waits for approval" --body "$body" >/dev/null
    fi
    ;;
  settle)
    id=$(record_id "${2:-}")
    [[ ${3:-} == approved || ${3:-} == rejected ]] || { error "settle needs approved or rejected"; exit 2; }
    open=$(issue_for "$id") # a failed lookup fails the step instead of passing as "none open"
    for n in $open; do
      gh issue close "$n" --comment "KBOB record \`$id\` was $3." >/dev/null
    done
    ;;
  *)
    echo "Usage: $0 check | approve <record id> | reject <record id> | notify <record id> | settle <record id> approved|rejected" >&2
    exit 2
    ;;
esac
