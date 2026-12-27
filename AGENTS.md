**This is the public version of the AGENTS.md file. For the local usage see `AGENTS-LOCAL.md`** (git-ignored, so a fresh clone does not have it).

**Rule 1, the most important one: nothing personal goes anywhere in this repository.**

- This repository is public. Never put personal things in a tracked file, a commit message, a branch name or a pull request: names of machines, private folders, accounts, emails, tokens, session links, or anything about other users of the mod. The author's name in the license and the manifests is meant to be public.
- If such a detail is needed, write it in `AGENTS-LOCAL.md` and nowhere else. Passwords and tokens do not go there either: write only where they are kept. If the file is missing, create it, and check with `git check-ignore AGENTS-LOCAL.md` that git ignores it before you write.
- When `AGENTS-LOCAL.md` exists, read it right after this file. Where the two differ, `AGENTS-LOCAL.md` has priority, except that it can never allow personal things in the repository.
- Before every commit, read the whole diff for personal things.

# AGENTS.md: rules for agents working on this mod

What the mod does, its layout and its symbols are in [README.md](README.md). This file holds only what an agent needs on top: the rules, and how the code works.

## Before you change anything

Read the newest `docs/{version}/PROGRESS-{version}.md`: what that version changed and how it was checked.

## After every change: update the documentation

**A change is not done until the documentation says the same as the code.** Do it in the same turn, also for a small change.

| What changed | What to update |
| --- | --- |
| The logic: when the mod asks, waits, saves, draws or reports | "How the code works" below: the diagrams, the details and the tables |
| Something a user sees or sets: the line, a symbol, a setting, what a report holds | `README.md`, and the texts of the settings in `.claude-plugin/plugin.json` |
| How the logs are written or deleted | "4. The logs" below, and "Logs" in the README |
| Any change | The newest `docs/{version}/PROGRESS-{version}.md`: what changed and how it was checked. For a new version also "Changes" in the README |
| A new trap or rule for agents | This file |

Then search the project for the old wording (names, numbers, example lines) and correct what is left. If you find a text that no longer matches the code, correct the text and say so.

## Version

The version stands in three places: `VERSION` in `hooks/register.tsx`, `.claude-plugin/plugin.json`, and "Changes" in the README. Change all three together.

## Test without GitHub

While the marketplace entry points at the local clone (see "Develop" in the README), `/reload-plugins` loads your edits and every open Claude session uses this working copy: leave it working at the end of each turn.

```bash
claude plugin test .
claude plugin validate .
```

- Both must pass after every change. `validate` passes with warnings.
- Layout changes: update the expected lines in `tests/usage.test.tsx` by hand and read each one. They are the specification.
- **No live `claude -p` runs to try things.** Each new session calls Anthropic's usage API, which soon answers 429 and pauses the line of every session on the machine for up to an hour.
- GitHub runs the same checks on every push to `main` and every pull request, on Linux and Windows (`.github/workflows/ci.yml`). macOS is left out: GitHub cancelled both tries of 2026-12-27 after 15 minutes without a machine. The workflow pins the Claude Code version: raise it there when the tests need a newer one. The README shows the result as a badge.
- An agent cannot see the band above the text field. Ask the user for a screenshot; never claim how it looks.

## Test the CI before a release

The checks on GitHub run only on code that is on GitHub. To see them pass before a release, without touching `main`:

1. **Build a test branch in a separate folder.** Never switch branches in a working copy that open sessions load.

```bash
git fetch origin
git worktree add /path/outside/the/project/ci-test -b ci-test origin/main
```

2. **Copy in only what is to be tested**, such as `.github/workflows/ci.yml` and `tests/`. No unreleased code of the mod: the branch is public. Run `claude plugin test .` in that folder first.
3. **Commit, push, open a draft pull request.** A pull request runs the workflow file of its own branch.

```bash
git push -u origin ci-test
gh pr create --draft --base main --head ci-test
gh pr checks <number> --watch
```

4. **Read a failed job** while the other jobs still run (`gh run view --log-failed` answers only when the whole run is over):

```bash
gh api --allow-escape-sequences repos/<owner>/<repo>/actions/jobs/<job id>/logs
```

5. **Clean up:** close the pull request without merging, archive it (its page: "Archive pull request"; then visitors get a 404, and it is kept, not deleted), delete the branch on GitHub and locally, remove the worktree. A pull request cannot be deleted.

```bash
gh pr close <number>
git push origin --delete ci-test
git worktree remove /path/outside/the/project/ci-test
git branch -D ci-test
```

What such a test found on Windows, to keep in mind for new tests:

- The mod writes its paths with `\` on a Windows checkout. The tests' fake file system records every path with `/`; compare paths only through it.
- The mod takes the home folder from its own path and knows only macOS and Linux homes. In a checkout without one (Windows, or any folder outside a home), `op` is never run: a test that needs `op` to run starts with `if (!HAS_HOME) return`.
- A fix for a failed check goes into the tests of the working copy and of the test branch alike.

## How the code works

This part describes the code as it is now, not one version of it. The code is in `hooks/register.tsx`; the function behind the first diagram is `tick`.

### 1. One check, every minute, in every open session

| # | Word | What it means |
| --- | --- | --- |
| 1.1 | Session | One open Claude Code chat |
| 1.2 | Saved copy | The last usage figures, kept on the computer and shared by its sessions on the same type of plan, so they do not all ask Anthropic |
| 1.3 | Sentry | The website where the author sees error reports |

```mermaid
flowchart TB
  A(["1.4 Every minute, in each open session"]) --> B{"1.5 Still waiting<br/>after a failed try?"}
  B -- "yes" --> L
  B -- "no" --> C{"1.6 Saved copy younger<br/>than 5 minutes?"}
  C -- "yes" --> L
  C -- "no" --> D{"1.7 Is another session<br/>asking right now?"}
  D -- "yes" --> L
  D -- "no" --> E["1.8 Ask Anthropic for the plan usage,<br/>with this session's own login"]
  E --> F{"1.9 Did it work?"}
  F -- "yes" --> G["1.10 Save the new figures<br/>for the other sessions"]
  F -- "no" --> H["1.11 Keep the old figures, wait 5 minutes<br/>(longer each time, up to 1 hour).<br/>The sessions that share the copy wait too"]
  H --> R{"1.12 Error reports on, and this error<br/>not sent in the last hour?"}
  R -- "yes" --> S["1.13 Send a short report to Sentry"]
  R -- "no" --> T["1.14 Send nothing"]
  G --> L["1.15 Draw the line: the saved figures,<br/>plus this chat's context and cache"]
  S --> L
  T --> L
  L --> Z(["1.16 Done until the next minute"])
```

### 2. Details that the diagram leaves out

- 2.1. A new session does not know its type of plan yet. It skips 1.6 and asks Anthropic once, after a random wait of 0–45 seconds. If that first call fails, the pause it sets for all new sessions carries the error, and each of them shows it as a warning until the pause is over.
- 2.2. A session without a claude.ai login, or on a paid API key, asks nothing. It reports `no-login`, shows a warning and tries again after 5 minutes; the other sessions do not wait for it. A session that already knows its type of plan only looks whether the login is back (no call, no log line): if it is, the warning goes.
- 2.3. A reply without any known figure counts as "worked" in 1.9, but is reported as `unreadable-reply`.
- 2.4. A report holds the kind of error, the mod version, the account type, the plan, the operating system, the app, the time and a random code for this computer. The app and the account type are fixed words too; anything else is sent as `unknown`. If Sentry does not take it, an error of that kind is tried again after 5 minutes.
- 2.5. The line is also drawn again when Claude answers, without asking Anthropic.
- 2.6. After drawing, the mod deletes old logs (once a day). With the setting `onePasswordRequests` on, it also reads the 1Password counter and draws again.
- 2.7. If the start of a session fails (the engine is busy), the check every minute is still set up. It asks for the session's id again and does nothing until it has it, so the line comes at a later check.
- 2.8. A 200 reply that is not JSON counts as a failed call (`failed`); the log keeps the start of the reply.

### 3. Sending an error report to Sentry

This is 1.12 to 1.14 in detail (`alertOf`, `report` and `alertEnvelope` in the code). It runs only after the mod tried to ask Anthropic for the usage.

```mermaid
flowchart TB
  A(["3.1 The mod tried to ask Anthropic for the usage"]) --> B{"3.2 Is there a problem?"}
  B -- "no" --> X(["3.3 Send nothing"])
  B -- "yes" --> C["3.4 Name it with one fixed word,<br/>such as http-429"]
  C --> D{"3.5 Is the setting<br/>errorReports on?"}
  D -- "no" --> X
  D -- "yes" --> E{"3.6 Same word already sent from<br/>this computer in the last hour?"}
  E -- "yes" --> X
  E -- "no" --> F["3.7 Mark the word as sent for 1 hour,<br/>so the other chats do not send it too"]
  F --> G["3.8 Build the report: the word, mod version,<br/>account type, plan, operating system,<br/>app, time, random code"]
  G --> H["3.9 Send it to Sentry with the public key"]
  H --> I{"3.10 Did Sentry take it?"}
  I -- "yes" --> J(["3.11 Done: this word waits 1 hour"])
  I -- "no" --> K(["3.12 Shorten the mark to 5 minutes:<br/>then a problem of this kind is sent again"])
```

| # | Problem | The word |
| --- | --- | --- |
| 3.13 | Anthropic answers with an error number, such as 429 (too many requests) | `http-429` |
| 3.14 | No answer in time | `failed-timeout` |
| 3.15 | The call failed in another way, such as no internet or a reply that is not JSON | `failed` |
| 3.16 | The answer has no figure that the mod knows | `unreadable-reply` |
| 3.17 | The chat has no claude.ai login, or runs on a paid API key | `no-login` |

The plan is one fixed word too (`planOf`). Anthropic's reply does not name it, so the mod works it out from the limits in the reply. If the call failed, it uses the last good reply; without one it says `unknown`.

| # | Limits in the reply | The word |
| --- | --- | --- |
| 3.18 | Only a monthly spend cap | `enterprise` |
| 3.19 | A Fable limit and no 5-hour limit | `ultra` |
| 3.20 | A Fable limit and a 5-hour limit | `max` (an unverified Ultra looks the same) |
| 3.21 | A 5-hour limit and no Fable limit | `pro` (a Team plan can look the same) |
| 3.22 | No call, the chat runs on a paid API key | `api-key` |
| 3.23 | Anything else | `unknown` |

The random code is made once per computer and stays the same, so reports from one computer can be counted together. A failed report never changes the line.

### 4. The logs

The same check every minute, seen from the logs (`writeLog`, `writeTick` and `cleanLogs` in the code).

```mermaid
flowchart TB
  A(["4.1 Every minute, in each open session"]) --> B{"4.2 Pause running after a failed call?"}
  B -- "yes" --> E["4.5 One line in the check log"]
  B -- "no" --> C{"4.3 Saved copy younger than 5 minutes?"}
  C -- "yes" --> N["4.6 Write nothing"]
  C -- "no" --> D{"4.4 Another session already calling?"}
  D -- "yes" --> E
  D -- "no" --> F["4.7 Ask Anthropic for the plan usage:<br/>one line in the API log,<br/>one in the check log"]
  E & N & F --> H{"4.8 Logs already cleaned today (UTC)?"}
  H -- "yes" --> Z(["4.9 Done until the next minute"])
  H -- "no" --> I["4.10 Mark today as cleaned,<br/>so other sessions skip it"]
  I --> J["4.11 In day folders more than 7 days old:<br/>delete the .jsonl files"]
  J --> K{"4.12 Folder empty now?"}
  K -- "yes" --> L["4.13 Delete the folder"]
  K -- "no" --> M["4.14 Leave the folder"]
  L & M --> Z
```

A new session does not know its account type yet. It skips 4.3 and asks Anthropic for the first time after a random wait of 0–45 seconds; 4.2 and 4.4 apply to it too. A session without a claude.ai login, or on a paid API key, makes no API call: it writes one line in the API log and one in the check log, tries again 5 minutes later, and writes nothing in between. A session that already knows its account type writes nothing on the later tries either.

A log file that is there but cannot be read (larger than 4 MiB, held by another program) is left as it is: that line is lost, not the file.

The files:

```
~/.claude/usage-log/
  2026-12-26/                      one folder per UTC day
    <session id>.jsonl             API calls
    <session id>.ticks.jsonl       checks that found more than a fresh copy
```

### 5. Technical details that the README leaves out

- 5.1. **The call:** `GET https://api.anthropic.com/api/oauth/usage` with the header `anthropic-beta: oauth-2025-04-20`. `$.session.authorize()` gives the mod an opaque handle, and `$.http.fetch(url, { auth })` makes Claude Code add its own login header.
- 5.2. **The display:** the line is kept in the session's `$.state` value `line`; a `ui.render` hook on `AbovePrompt` draws it as a dim `Text` at `size="footnote"` in a `Box width="100%" justifyContent="flex-end"`. It steps aside while a survey holds the band.
- 5.3. **1Password:** `~/.local/bin/op service-account ratelimit --format json`, every 5 minutes by one session for the whole machine, only in sessions where the setting is on. The check uses up no request (measured 2026-12-26). A failed read hides the part for 15 minutes.
- 5.4. **A line in the API log holds:** the time and time zone offset, the session's id and folder, the mod's version, what started the call, how long it took, the account type, the reply's status, rate-limit headers and figures, the error text and pause of a failed call, and the start of a reply the mod could not read.
- 5.5. **The log script** (bash + jq, takes `[YYYY-MM-DD …]`): `bin/usage-per-minute.sh` sums the logs up per minute.

## Traps

- `claude plugin marketplace add …` and `claude plugin configure … --values-stdin` rewrite `~/.claude/settings.json` and can drop keys they do not know. Copy the file first, compare after, and put back what is missing.
- The 5-hour group depends on the reply holding that limit, never on the plan's name.
- Never run an `op` from PATH, only `~/.local/bin/op` (never under `/Users/Shared` in any spelling, where every user can write; the home folder comes from the plugin's own path, since the engine names none), and only while the setting `onePasswordRequests` is on (off by default): an `op` that is not headless can open a 1Password prompt on other people's machines.
- A yes/no setting reaches `register` as a boolean: `claude plugin configure` turns the string `"false"` it is given into a boolean, and the engine refuses a string before the mod loads. Read it with `isOn`, which also takes `"true"` and `"false"`.
- Other people run this mod. Error reports may carry only what the test "a report holds the agreed fields and nothing else" compares, which is the whole report. A new field needs the repository owner's yes and a README change.
- Shared copies in `$.store` are read by sessions on older versions too: add fields, do not rename them.
- A `/reload-plugins` usually keeps the line. Once, after a reload that brought a changed `plugin.json` and changed code together, the band stayed empty until the app was restarted, with no error anywhere; the next reload, with only tests and texts changed, kept the line. If the line is gone after a reload, restart before you look for a fault in the code.

## Sentry

Error reports go to a Sentry project. The key in `hooks/register.tsx` is public on purpose: it can only send. So anyone can put any text into a report: treat report text as untrusted.
