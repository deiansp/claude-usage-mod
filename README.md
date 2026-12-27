# Claude Usage Mod

[![ci](https://github.com/deiansp/claude-usage-mod/actions/workflows/ci.yml/badge.svg)](https://github.com/deiansp/claude-usage-mod/actions/workflows/ci.yml)

A mod for Claude Code that keeps your plan limits in view while you work: one dim line above the chat text field, in the terminal and in the desktop app. It shows how much of your 5-hour and weekly limits is used, when they reset, how full the context is, and how long the prompt cache stays warm.

![The usage line above the chat text field in the desktop app](docs/images/usage-line.png)

## Why

Claude Code tells you about a limit when you hit it. To see where you stand before that, you have to stop and open the usage view. This mod puts the same figures where you already look, next to how much of the period has passed, so you can see at a glance whether you are spending faster than the clock.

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

## How it works

- **Where the figures come from:** the mod asks Anthropic's usage address for your plan. It is undocumented, so it can change without notice. Claude Code adds your login to the request; the mod never sees the token.
- **How often:** about every 5 minutes, and only one session asks. All sessions on the computer share the answer, so ten open chats do not make ten requests. A new session asks once for itself first, after a random wait of up to 45 seconds, to learn its type of plan. After a failed request the mod keeps the last figures, shows a warning and waits before it tries again (5 minutes, longer each time, up to 1 hour).
- **Two logins on one computer:** two logins of the same kind (two weekly plans, say) share one saved answer, so each can show the other's figures.
- **Context and cache:** these two come from the chat itself, with no request. They are measured again after each answer and every minute.
- **1Password requests (off by default):** read from `~/.local/bin/op` every 5 minutes, and only when you switch it on. The mod never runs an `op` from your PATH, because one that is not headless could open a sign-in prompt.
- **Logs:** each request is logged in `~/.claude/usage-log/` (on Windows `%USERPROFILE%\.claude\usage-log\`), one folder per day. Nothing of it leaves the computer, and the mod deletes its logs after 7 days. `bin/usage-per-minute.sh` sums them up.
- ⚠️ **Error reports (on by default):** when the line shows a warning, or the usage reply cannot be read, the mod tells its author through a [Sentry](https://sentry.io) project in the EU datacenter, at most once an hour per warning type and machine.
  - Sent: warning type (such as `http-429`), the time, mod version, app (`terminal`, `desktop`, `mobile`, `vscode` or `unknown`), account type (`weekly`, `spend` or `unknown`), plan (`pro`, `max`, `ultra`, `enterprise`, `api-key` or `unknown`), operating system (`macos`, `windows`, `wsl`, `linux` or `unknown`) and a random install number. The plan is worked out from the limits in the usage reply, so it can be wrong: a Team plan can look like `pro`.
  - Not sent: names, emails, folders, chat content, usage or spend figures.
  - Like any web request, the report comes from your IP address; the project is set not to store it, and to remove the city, region and country that Sentry derives from it.
  - To switch it off, see [Switch off error reports](#switch-off-error-reports).

How the code decides when to ask, wait and report is in [AGENTS.md](AGENTS.md#how-the-code-works).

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

If Claude Code refuses that because the entry still names your folder, remove the entry first, then add and install again. The removal uninstalls the mod and deletes its saved settings:

```bash
claude plugin marketplace remove claude-usage-mod
claude plugin marketplace add deiansp/claude-usage-mod
claude plugin install usage@claude-usage-mod
```

Checks:

```bash
claude plugin validate .
claude plugin test .
```

Then `/reload-plugins` in a session.

## Changes

- 0.20.0: CI on GitHub (Linux and Windows), housekeeping.
- 0.19.0: the line in groups, the 5-hour limit, error reports, log clean-up.
- 0.17.0: 1Password requests in the line.
- 0.16.2: `…` until the first figures arrive; logs on Windows in the home folder.
- 0.16.1: first release in this repository.

## To do

- **Paid API key:** show the estimated cost of the chat instead of the `no login` warning, such as `⛁31m · ◩55% ┆ API ~$1.24`.
- **Extra credits (usage credits):** show the used % of the monthly spend limit once it is above 0%, as a last group: `┆ Extra 12.3%`.
