# Usage mod 0.19.0: progress

What 0.19.0 changed against 0.17.0, and how each change was checked. How the mod and its logs work: "How the code works" in [AGENTS.md](../../AGENTS.md#how-the-code-works).

## Done

| # | What | Checked |
| --- | --- | --- |
| 1 | The line in groups split by ` ┆ `: session (cache, 1Password requests, context), 5-hour limit, week; no space after ꄗ | tests; a screenshot of the desktop app, line without a 5-hour group: it fits and `┆` is drawn |
| 2 | 5-hour limit with its own ◷ and ↺, shown only when the reply has one | tests; never seen with a real reply |
| 3 | `Fable` shortened to `Fab`; `5h:` and `Week:` with a colon | tests |
| 4 | Warnings reported to Sentry, with the setting `errorReports` (on by default). The key in the code can only send | tests; one real `http-429` arrived. The README's command was run off and on again: both times the settings file held a boolean. The test kit shows that the engine refuses a string for it before the mod loads. Not checked: that a running session stops sending after the restart |
| 5 | Logs: a check that finds the shared copy fresh writes no line; once per UTC day, one session deletes the `.jsonl` files in day folders more than 7 days old (today and the 7 days before stay), then the empty folder | tests; a real engine run on a fake log folder: old days gone, a link, another folder and a foreign file kept, no second run that day, no question to the user. Not tried on Windows |
| 6 | ◩ is measured against the auto-compact window (tokens of the last response / that window), not the model's full window; the size follows in brackets when it is smaller than the model's full window: `◩75% (400k)` | tests; Claude Code reported the window correctly for no setting, 250k, 400k, 1M and auto-compact off |
| 7 | 1Password requests behind the setting `onePasswordRequests`, off by default: without it `op` is not run and a shared counter is not drawn | tests |
| 8 | A session without a claude.ai login sets no shared pause and gives the discovery turn back; it waits 5 minutes on its own, with no claim and no log line in between | 2 tests |
| 9 | A failed draw (busy store) no longer skips the log clean-up and the 1Password read, and no longer stops the `session.measure` chain | test for the check; the `session.measure` path by reading |
| 10 | The start of a monthly period for a reset on the 29th to 31st; a shared copy, pause, turn or report mark from the future (clock set back) no longer holds | tests for the copy, the pause and the discovery turn; the others by reading |
| 11 | `bin/usage-per-minute.sh` ends with its totals and exit 0 on a day without an API-log file | a run on a scratch log folder |
| 12 | Reports also hold the plan, worked out from the limits, and the operating system, both as fixed words | 4 tests. `$.session.info().platform` gave one of the fixed words in a throwaway mod. The Pro, Max and Ultra rules come from Anthropic's help page; the rule was right on two real replies, and not every plan was seen with a real reply. No real report with the new fields was sent |
| 13 | A session on a paid API key no longer asks for plan limits; before, a failed call paused the discovery of the other sessions | test; a throwaway mod showed that Claude Code gives such a session a login of the kind `api-key` |
| 14 | Enterprise: `used: 12.3%` instead of `$12.3%`, and one ◷ figure | tests |
| 15 | A failed first call of a new session: the shared pause carries the error, and every new session shows it as a warning while the pause runs (before: only `…`) | 3 tests; not seen in a real session |
| 16 | In a report, the app and the account type are fixed words; anything else is sent as `unknown` | test |
| 17 | A report that Sentry does not take is tried again after 5 minutes (before: at the next failed call) | test |
| 18 | A log file that is there but cannot be read is left as it is (before: replaced by the one new line) | test with the fake engine; not tried with a real file over 4 MiB |
| 19 | `op` is never run from `/Users/Shared`, and no log goes to a `.claude` folder made up from that name | test |
| 20 | A session that knows its account type and had no login looks again every 5 minutes without a call; when the login is back the warning goes (before: it stayed until that session won a call) | 2 tests |
| 21 | Tests for what was only read before: the pause as long as `retry-after`, the context figure forgotten after an emptied conversation (it fails when that line is taken out), a report mark from the future | tests |
| 22 | `plugin.json` names the two hosts the mod reaches | `claude plugin validate .` |
| 23 | Test for the turn of the sessions that know their account type: no call while another session holds it | test; it fails when that line is taken out |
| 24 | The README and the traps say that `op` is found through the folder the mod is installed under | by reading |
| 25 | The shared folder is refused in any spelling (`/Users/shared` is the same folder on macOS); before, only `/Users/Shared` was | test; it fails with the old pattern |
| 26 | The text of the setting `errorReports` says that a reply the mod cannot read is reported too | `claude plugin validate .` |
| 27 | The log lines written through `$.fs.exists` were seen in real sessions: after the app restart, the day's log files of sessions on 0.19.0 hold lines written by this code, three of them more than one line | counted in the day's log folder |
| 28 | A 200 reply that is not JSON keeps its start in the log, as the README says; it still counts as a failed call (`failed`, never `failed-timeout`, whatever the reply's text says) and the old figures stay | 2 tests; each fails without its line |
| 29 | A start that fails (the engine busy) still sets the minute timer, which asks for the session's id again and makes no call and no log file until it has it; before, such a session had no check and no line until the next start | test; it fails with the old code. Not seen in a real session |
| 30 | `bin/usage-per-minute.sh` counts a session's first call as a request (also one that found no login and called nothing) and no longer counts a line without a login as a failed request; a 200 reply the mod could not read counts as failed | run on a made-up log folder |
| 31 | The README names every field of a log line and says that an emptied day folder is removed | by reading the code |

```
⛁31m · ꄗ655/1000 · ◩55% ┆ 5h: 1% · ◷39.0% · ↺3h3m ┆ Week: 3% · Fab 0% · ◷30.9% · ↺4d20h3m
⛁31m · ◩55% ┆ Week: 3% · Fab 0% · ◷30.9% · ↺4d20h3m                    (no 5-hour limit, 1Password requests off)
⛁53m · ◩22% ┆ used: 12.3% · ◷24.1% · ↺3w2d13h1m                       (Enterprise)
```

`claude plugin test .`: 84 pass.

## Known limits

1. Two logins of the same account type on one machine share one copy of the figures (see "Two logins on one computer" in the README).
2. While sessions on an older version are open, they write the shared copy without the 5-hour figures, so the 5-hour group can come and go until every session is reloaded.
3. The line is about 95 characters long; it was not looked at in a narrow window.
4. Four tests (the three that run `op`, and "a busy store while drawing") pass only in a clone under `/Users/<name>`, `/home/<name>` or `/root`: elsewhere the mod finds no home folder and never runs `op`. Seen in a copy under a temp folder: these four fail, the others pass. Since 0.20.0 they step aside there and pass.
5. Seen once, cause not found: after a `/reload-plugins` that re-read the mod's folder, the line was gone in a desktop session and came back only when the app was restarted. The same files draw on a fresh start, and a later reload that re-read the folder with only tests and texts changed kept the line. The README now says to restart after an update.
6. A session that draws no line (started with `-p` or by a program) still asks for the usage once it lives longer than the first wait, and can send a report.
7. Two checks of one session that overlap can lose one log line; the figures and the line are not touched.
