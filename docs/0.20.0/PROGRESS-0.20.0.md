# Usage mod 0.20.0: progress

What 0.20.0 changed against 0.19.0, and how each change was checked. The plan: [PLAN-0.20.0.md](PLAN-0.20.0.md).

## Done

| # | What | Checked |
| --- | --- | --- |
| 1 | The README starts with what the mod is: the title is "Claude Usage Mod", not "Usage"; a new section "Why"; "Install" comes before "Examples". Two more texts changed: "Develop" says what to do when going back to the published version is refused, and known limit 1 of 0.19.0 points at the README point as it is now | by reading the headings and the top; both checks run again |
| 2 | "Changes" in the README is one short line per version. "How it works" is shorter and written for a reader, not for the code; the technical details it held moved to "5. Technical details that the README leaves out" in `AGENTS.md` | by reading both texts against the old section; both checks run again |
| 3 | A workflow for GitHub Actions (`.github/workflows/ci.yml`, Claude Code pinned to 2.1.353; Linux and Windows. macOS was taken out after the runs of row 4) and its badge under the README title | the three commands of the workflow run on the Mac with 2.1.353 and pass; the file parses as YAML. Run on GitHub: row 4 |
| 4 | The tests also hold for a Windows checkout: the fake file system records every path with `/`; the four tests that need `op` to run step aside where the plugin path has no home folder, and a new test checks that `op` is not run there. No line of the mod changed for this | First run on GitHub (0.19.0 code, 2026-12-27): Linux pass, Windows 7 of 84 fail. After the fix: Linux pass, Windows pass. macOS: no machine was assigned, GitHub cancelled the job after 15 minutes, twice; the tests pass on a Mac locally (85 pass) |
| 5 | `AGENTS.md` has a section "Test the CI before a release": the steps of the test of row 4, and what it found on Windows. "Changes" in the README names the CI for 0.20.0 | by reading it against the commands that were run for row 4 |

## Not done yet

1. macOS on GitHub: not part of the workflow. To add it again, put `macos-latest` back into the list of systems in `.github/workflows/ci.yml`.
