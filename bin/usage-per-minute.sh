#!/usr/bin/env bash
# Per-minute summary of the usage mod's logs: how many sessions logged a check, how many API requests,
# how many checks made no request, and how many requests failed (429 or other). A session's first call counts as a
# request, also when it found no login and so called nothing; such a line is not counted as a failed request.
# A 200 reply the mod could not read (status 200 with an error) counts as failed.
# Since 0.19.0 a check that finds the shared copy fresh is not logged, so sessions_logged is not the number of open
# sessions and quiet minutes are missing. Logs older than 7 days are deleted by the mod.
# Usage: usage-per-minute.sh [YYYY-MM-DD ...]   (default: today, UTC)
# Reads ~/.claude/usage-log/<day>/*.ticks.jsonl (one line per logged check per session, since 0.4.0)
# and ~/.claude/usage-log/<day>/<session>.jsonl (one line per API request).
set -euo pipefail
DIR="${USAGE_LOG_DIR:-$HOME/.claude/usage-log}"
DAYS=("$@"); [ ${#DAYS[@]} -eq 0 ] && DAYS=("$(date -u +%F)")
command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }

ticks=(); reqs=()
for d in "${DAYS[@]}"; do
  for f in "$DIR/$d"/*.ticks.jsonl; do [ -e "$f" ] && ticks+=("$f"); done
  for f in "$DIR/$d"/*.jsonl; do [[ -e "$f" && "$f" != *.ticks.jsonl ]] && reqs+=("$f"); done
done
[ ${#ticks[@]} -eq 0 ] && { echo "No tick files for ${DAYS[*]} in $DIR (tick logging starts with mod 0.4.0)." >&2; exit 1; }

{ cat "${ticks[@]}" | jq -c '{m: .ts[0:16], s: .session_id, t: "tick", a: .action}'
  if [ ${#reqs[@]} -gt 0 ]; then cat "${reqs[@]}" | jq -c '{m: .ts[0:16], s: .session_id, t: "req", st: (if .status == 200 and .error then "failed" else (.status|tostring) end)}'; fi
} | jq -rs '
  group_by(.m) | map({
    minute: .[0].m,
    has_ticks: (map(select(.t == "tick")) | length > 0),
    sessions: ([.[] | select(.t == "tick") | .s] | unique | length),
    requests: ([.[] | select(.t == "tick" and (.a == "request" or .a == "discover"))] | length),
    reads:    ([.[] | select(.t == "tick" and (.a | startswith("read")))] | length),
    store_errors: ([.[] | select(.t == "tick" and .a == "store-error")] | length),
    http_429: ([.[] | select(.t == "req" and .st == "429")] | length),
    http_other_fail: ([.[] | select(.t == "req" and .st != "200" and .st != "429" and .st != "no-login")] | length)
  }) | select(length > 0)
  | (["minute_utc","sessions_logged","requests","reads","store_errors","429","other_fail"] | @tsv),
    (.[] | if .has_ticks then [.minute, .sessions, .requests, .reads, .store_errors, .http_429, .http_other_fail]
           else [.minute, "-", "-", "-", "-", .http_429, .http_other_fail] end | @tsv)
' | column -t -s $'\t'
# Totals over minutes with tick data ("-" rows: before mod 0.4.0, only request lines exist)
{ cat "${ticks[@]}" | jq -c '{m: .ts[0:16], s: .session_id, a: .action}'; } | jq -rs '
  group_by(.m) | map({s: (map(.s)|unique|length), r: (map(select(.a=="request" or .a=="discover"))|length), d: (map(select(.a|startswith("read")))|length)})
  | "\nTOTAL (minutes with tick data: \(length))  max sessions_logged/min=\(map(.s)|max)  max requests/min=\(map(.r)|max)  requests=\(map(.r)|add)  reads=\(map(.d)|add)"'
if [ ${#reqs[@]} -gt 0 ]; then cat "${reqs[@]}" | jq -rs '"HTTP over all request lines: total=\(length)  429=\(map(select(.status==429))|length)  other_fail=\(map(select((.status!=200 and .status!=429 and .status!="no-login") or (.status==200 and .error)))|length)"'; fi
