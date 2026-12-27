# Usage mod 0.20.0: plan

Housekeeping only: texts, tests and CI, no change in what the mod does. The mod's code is the code of 0.19.0 with a new version number. What was done: [PROGRESS-0.20.0.md](PROGRESS-0.20.0.md).

## What belongs to 0.20.0

| # | File | Change |
| --- | --- | --- |
| 1 | `README.md` | The top: the title "Claude Usage Mod", what the mod is, the section "Why", "Install" before "Examples" |
| 2 | `README.md` | "Changes": one short line per version, with the entry for 0.20.0 |
| 2a | `README.md`, `AGENTS.md` | "How it works" shorter; its technical details move to `AGENTS.md`, section 5. |
| 2b | `.github/workflows/ci.yml`, `README.md`, `AGENTS.md` | New: GitHub runs `claude plugin validate .`, `claude plugin test .` and `bash -n` on the scripts on every push to `main` and every pull request, on Linux and Windows; a badge under the README title that shows the result; one line for agents, and the section "Test the CI before a release" |
| 2c | `tests/usage.test.tsx` | The fake file system and the tests that need `op` also hold for a Windows checkout; one new test. Needed for the checks of 2b to pass on Windows |
| 3 | `hooks/register.tsx`, `.claude-plugin/plugin.json` | Version 0.20.0 |
| 4 | `docs/0.20.0/`, `docs/0.19.0/PROGRESS-0.19.0.md` | This plan and the progress file; two pointers in the progress file of 0.19.0 |

## What does not belong to it

Any change in what the mod does.
