# Usage

A Claude Code mod that keeps your plan usage in view: one dim line, right-aligned, in the band directly above the chat text field.

![The usage line above the chat text field in the desktop app](docs/images/usage-line.png)

## Examples

Plans with a 5-hour limit:

```
⛁31m · ꄗ23/1000 · ◩55% ┆ 5h: 1% · ◷39.0% · ↺3h3m ┆ Week: 3% · Fab 0% · ◷30.9% · ↺4d20h3m
```

- `⛁31m`: 31 minutes left until the prompt cache gets cold
- `ꄗ23/1000`: 23 of 1000 1Password API requests used in the current 24-hour window ([if you switch them on](#show-1password-requests))
- `◩55%`: about 55% of the context is full (measured after each answer and every minute)
- `5h: 1%`: 1% of the 5-hour limit is used
- `◷39.0%`: 39% of these 5 hours has passed
- `↺3h3m`: the 5-hour limit starts again in 3 hours and 3 minutes
- `Week: 3%`: 3% of the weekly limit for all models is used
- `Fab 0%`: 0% of the weekly limit for Fable is used
- `◷30.9%`: 30.9% of the week has passed
- `↺4d20h3m`: the weekly limits start again in 4 days, 20 hours and 3 minutes

Plans without a 5-hour limit:

```
⛁42m · ◩24% ┆ Week: 74% · Fab 94% · ◷90.9% · ↺15h20m
```

Enterprise, with a monthly spend cap:

```
⛁53m · ◩22% ┆ used: 12.3% · ◷24.1% · ↺3w2d13h1m
```

After a failed call: a warning and the age of the figures:

```
⚠ 429 6m old · ⛁42m · ◩24% ┆ Week: 77% · Fab 94% · ◷90.9% · ↺15h20m
```

A new session, until its first figures arrive (usually within a minute):

```
⛁59m · ◩11% ┆ …
```

If its first call fails, it shows the warning until the next try:

```
⚠ 429 · ⛁59m · ◩11% ┆ Week: – · Fab –
```

## What the parts mean

| Part | Meaning |
|---|---|
| ⛁ | Prompt-cache countdown: whole minutes until the conversation's cache expires, `⛁cold` once it has |
| ꄗ | 1Password service-account requests used / limit in the current 24-hour window, for the whole account (all machines). Off by default: see [Show 1Password requests](#show-1password-requests) |
| ◩ | Context used, in % of the auto-compact window (the base `/context` uses), so it follows your own setting. When that window is smaller than the model's full window, its size stands behind it: `◩75% (400k)`. To change it, use `/autocompact 1m`, `/autocompact 400k` etc. Note: `/autocompact auto` goes back to Claude Code's [own default for the model](https://code.claude.com/docs/en/model-config#default-auto-compact-thresholds) |
| 5h | 5-hour limit, used %. Shown only when the usage reply has one, whatever the plan is called |
| ◷ | Share of that group's period (5 hours, week, month) already gone, to compare with the % used |
| ↺ | Countdown to that group's reset |
| Week | Weekly limit, all models, used % |
| Fab | Weekly limit scoped to Fable, used % |
| used | Enterprise only: monthly spend cap used %, shown instead of Week and Fab |

## Install

At the prompt of a terminal session:

```
/plugin install usage --marketplace deiansp/claude-usage-mod
```

From a shell:

```bash
claude plugin install usage --marketplace deiansp/claude-usage-mod
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `deiansp/claude-usage-mod`, then **Add plugin**.

Needs a claude.ai subscription login (Pro, Max, Ultra, Team or Enterprise). With an API key or a third-party provider there is no usage figure and the line says so.

## How it works

- **Login:** `$.session.authorize()` gives the mod an opaque handle; `$.http.fetch(url, { auth })` makes Claude Code add its own login header. The mod never sees the token.
- **API:** `GET https://api.anthropic.com/api/oauth/usage` with `anthropic-beta: oauth-2025-04-20`. It is undocumented, so its shape can change without notice.
- **Shared fetch:** all sessions on one machine with the same account type share one copy of the numbers in the mod's `$.store`, refreshed when older than 5 minutes, by one session at a time. The reply does not say whose account it is, so two different logins of the same type on one machine (two weekly plans, say) share that copy too, and each can show the other's figures. A failed call sets a shared pause (`retry-after`, else 5 min, doubling to 1 h). Each new session learns its account type (weekly or spend) from one call of its own, after a random wait of 0–45 s.
- **1Password requests (off by default, since 0.19.0):** `~/.local/bin/op service-account ratelimit --format json`, every 5 minutes by one session for the whole machine, and only in sessions where the setting is on. The check uses up no request (measured 2026-12-26). A failed read hides the part for 15 minutes. An `op` found on PATH is never run, because one that is not headless could open a sign-in prompt; nor is one under `/Users/Shared`, in any spelling.
- **Display:** the line is kept in the session's `$.state` value `line`; a `ui.render` hook on `AbovePrompt` draws it as a dim `Text` at `size="footnote"` in a `Box width="100%" justifyContent="flex-end"`. It steps aside while a survey holds the band.
- **Logs:** every API call is written to `~/.claude/usage-log/<UTC day>/<session id>.jsonl`; a once-a-minute check goes to `.ticks.jsonl` next to it, unless it only found the shared copy fresh. A line holds the time and time zone offset, the session's id and folder, the mod's version, what started the call, how long it took, the account type, the reply's status, rate-limit headers and figures, the error text and pause of a failed call, and the start of a reply the mod could not read; nothing of it leaves the machine (on Windows `%USERPROFILE%\.claude\usage-log\…`, since 0.16.2). Once a day the mod deletes its log files that are more than 7 days old, without asking. It touches only `.jsonl` files in that folder's day folders, and a day folder it has emptied. `bin/usage-per-minute.sh [YYYY-MM-DD …]` (bash + jq) sums them up per minute.
- ⚠️ **Error reports (on by default, since 0.19.0):** when the line shows a warning, or the usage reply cannot be read, the mod tells its author through a [Sentry](https://sentry.io) project in the EU datacenter, at most once an hour per warning type and machine. Sent: warning type (such as `http-429`), the time, mod version, app (`terminal`, `desktop`, `mobile`, `vscode` or `unknown`), account type (`weekly`, `spend` or `unknown`), plan (`pro`, `max`, `ultra`, `enterprise`, `api-key` or `unknown`), operating system (`macos`, `windows`, `wsl`, `linux` or `unknown`) and a random install number. The plan is worked out from which limits the usage reply holds, so it can be wrong: a Team plan can look like `pro`. Not sent: names, emails, folders, chat content, usage or spend figures. Like any web request, the report comes from your IP address; the project is set not to store it, and to remove the city, region and country that Sentry derives from it. To switch it off, see [Switch off error reports](#switch-off-error-reports).

## Switch off error reports

From a shell, whichever app you use:

```bash
echo '{"errorReports":"false"}' | claude plugin configure usage@claude-usage-mod --values-stdin
```

Then restart Claude Code. Use `"true"` to switch it on again. The command rewrites `~/.claude/settings.json`: keys in it that Claude Code does not know can be lost, so copy the file first if you keep such keys.

In a terminal session you can also use **Send error reports** in `/config`, or `/plugin configure usage@claude-usage-mod`. The desktop app does not open that `/config` menu.

Or write it yourself in `~/.claude/settings.json`:

```json
{
  "pluginConfigs": {
    "usage@claude-usage-mod": {
      "options": {
        "errorReports": false
      }
    }
  }
}
```

## Show 1Password requests

Only for a machine where `~/.local/bin/op` is headless: a script or binary that works with a service-account token and never asks you to sign in. The mod takes the home folder from the path it is installed under, so switch this on only for a mod installed under your own home folder: loaded from another user's folder, it would run that user's `op`. From a shell:

```bash
echo '{"onePasswordRequests":"true"}' | claude plugin configure usage@claude-usage-mod --values-stdin
```

Then restart Claude Code. Use `"false"` to switch it off again.

## Update

After a new version is pushed:

```bash
claude plugin marketplace update claude-usage-mod
claude plugin update usage@claude-usage-mod
```

Then restart Claude Code. `/reload-plugins` in an open session also loads the new version, but after one such update the line was gone until a restart (seen once, cause not found). A session still on an older version keeps writing the shared copy in its old form, so until all are restarted the 5-hour group can come and go.

## Develop

Try changes without a push: point the marketplace at your clone once, then every `/reload-plugins` reads the folder as it is.

```bash
claude plugin marketplace add /path/to/your/clone
```

Back to the published version:

```bash
claude plugin marketplace add deiansp/claude-usage-mod
```

Checks:

```bash
claude plugin validate .
claude plugin test .
```

Then `/reload-plugins` in a session.

## Changes

- 0.19.0: the line is split into groups with ` ┆ `: session (cache, 1Password requests, context), 5-hour limit, week. New: the 5-hour limit with its own ◷ and ↺. Enterprise shows `used: 12.3%` instead of `$12.3%`, and one ◷ figure instead of two. `Fable` is now `Fab`, and `ꄗ 23/1000` is now `ꄗ23/1000`. The context figure is measured against the auto-compact window, no longer always against the model's full window, and shows its size when it is the smaller one. Warnings are reported to the author, with a switch to turn that off (see How it works). The 1Password requests are now off until you switch them on (see Show 1Password requests). A session without a claude.ai login, or on an API key, no longer delays the first figures of the other sessions. A new session whose first call fails shows the warning, not only `…`. Checks that find nothing new are no longer logged (95% of the lines on one day), and logs more than 7 days old are deleted once a day.
- 0.17.0: `ꄗ 23/1000` before the context figure: 1Password service-account requests used and the daily limit.
- 0.16.2: a new session shows `…` instead of `Week – · Fable –` until its first figures arrive (it waits a random 0–45 s, so sessions opened together do not hit the rate limit); on Windows the logs go to `%USERPROFILE%\.claude\usage-log`, not into the plugin cache.
- 0.16.1: first release in this repository.

## To do

- **Paid API key:** show the estimated cost of the chat instead of the `no login` warning, such as `⛁31m · ◩55% ┆ API ~$1.24`.
- **Extra credits (usage credits):** show the used % of the monthly spend limit once it is above 0%, as a last group: `┆ Extra 12.3%`.
