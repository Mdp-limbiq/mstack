# Operating mstack

What a person who installs and runs mstack needs, and no other file says. What the program guarantees is in [`spec.md`](spec.md). What each role does is in its instruction, under [`../guidance/`](../guidance/).

## Install

Node `^24.22.3 || >=26.13.1`, on macOS or Linux. The steps are in the [README](../README.md#install). `mstack setup` says, for the machine and for a project, what is there and what is missing, with one command for each thing; it changes nothing until it is called with `--install`. `mstack init` starts a new project, and an existing one is adopted through the owner's chat.

## `mstack.yaml`, in the product's branch

It says how the product is prepared, checked, started and merged. `init` writes it in one commit of the base.

```yaml
format: "2.0"
base: main
prepare: npm ci                  # makes a fresh clone ready. Optional
prepare_inputs: [package.json, package-lock.json]      # what its result depends on. Required with `prepare`
checks:
  quick: npm run check:quick     # finds most of the faults in under 2 minutes. `null`: nobody filled it in
  full: npm run check
  target_minutes: 5              # what nine of every ten full runs should take at most. Default: 5
  timeout_minutes: 20
judges: [package.json, scripts/, vitest.config.ts]     # what decides whether a check passes. An edit there is a question for the reviewer
start: docs/run-the-product.md   # how a reviewer starts and uses the product
serve:                           # only for a product that stays running. Optional
  command: npm run dev -- --port "$MSTACK_PORT_BASE"
  ready: { path: /health }       # or { command: "npm run is-up" }
  timeout_seconds: 60
product: [web]                   # what a user touches: web | ios | desktop | api | command
danger: [src/payments, src/auth] # where an error costs money, access or data
danger_infrastructure: [.github/workflows/]            # the pipeline and the code of the infrastructure. They count as danger too
documents: [docs/, README.md]    # what the documenter may change
ignore_paths: [docs/]            # a change only there keeps the result of the checks. Default: none
infrastructure_read_at: { cron: "0 9 * * *", time_zone: UTC } # when production is read, with no target. Default: at each start
merge:
  push: origin                   # the remote that the owner named, or: none. `mstack init` writes none unless the owner named one
settings:                        # optional. Give only the values this project changes
  duties:
    attempts: 4
    reminder_seconds: 60
```

A check runs through `sh -c` in a clean clone, with its own `HOME`, temporary folder and ports (`MSTACK_PORT_BASE`, ten in a row). Exit 0 is a pass and anything else a failure. mstack does not say what a project checks.

Checks use the base version of `mstack.yaml`. While `checks.full` is exactly the failing placeholder from `init`, a change that only edits the root `mstack.yaml` and replaces that placeholder uses its own preparation, commands and timeout. An edit of `mstack.yaml` or of anything in `judges` puts a question in the list of its reviewer.

`mstack check --own [commit]` tries the commands in that commit’s `mstack.yaml`. Its result never counts for merge.

**Settings that no longer exist.** `checks.slots` in `mstack.yaml`, `limits.review_rounds` and `roles.<role>.after_two_failures` in `project.yaml`, and `no_product` in a change are read and ignored, and `mstack setup` names each one that is still written. `merge.with: command` (and `merge.command`) is refused when the file is read, and the refusal says what to remove: changes are merged by the queue.

### Project settings

The package supplies [settings.yaml](../settings.yaml). Each command reads the overrides from the base branch. The supervisor keeps the first valid settings until restart. If it cannot read them, it raises one flag, uses the package defaults and retries. Seven ranges are narrower than in 2.0.3, so that a project cannot put off the passing up of a duty, keep fewer than three copies, or take more of the machine than the projects that share it: `duties.attempts`, `duties.reminder_seconds`, `duties.silent_minutes`, `kept.copies`, and in admission `start_seconds`, `load_per_core` and `promote_minutes`, where the packaged value is the loosest one. A value of the base that 2.0.3 allowed and is now outside its range is read as the packaged one, with one flag that names it. A program outside a project uses the package defaults. `mstack setup` names the keys inside `settings` that this version does not know, without showing their values. They are ignored. Checks refuse a known setting outside its range and any unknown key elsewhere in `mstack.yaml`.

Each line gives the default and the allowed range, including both ends. Use whole numbers except for `load_per_core`.

**Duties and restarts**

- `duties.attempts` = 3 (1–5). Turns per role before passing a duty up, including its first message.
- `duties.reminder_seconds` = 0 (0–900). Wait after an unfinished turn before reminding the role.
- `duties.poll_seconds` = 30 (5–120). Look for duties again even when nothing changed.
- `duties.retry_seconds` = 10 (5–60). First rest after a failed turn, delivery or job.
- `duties.max_retry_seconds` = 600 (60–3600). Stop doubling the rest at this length.
- `duties.delivery_failures` = 3 (1–10). Report this many consecutive delivery failures.
- `duties.turn_failures` = 5 (1–10). Report this many consecutive failed turns.
- `duties.restart_seconds` = 1 (1–60). Wait before restarting a failed service or dsh.
- `duties.restart_failures` = 3 (2–6). Pause a supervisor service or dsh after this many stops.
- `duties.restart_window_minutes` = 10 (5–60). Count stops within this time.
- `duties.restart_pause_minutes` = 10 (5–60). Wait this long after repeated stops.
- `duties.resume_seconds` = 60 (30–300). Count a crash this soon after resuming a session.
- `duties.resume_failures` = 2 (2–5). Pass duties up after this many consecutive crashes on resume.
- `duties.opening_failures` = 2 (2–5). Pass duties up after this many consecutive crashes opening a new session.
- `duties.lost_seconds` = 60 (60–300). Wait this long before returning a delivery that began no turn.
- `duties.silent_minutes` = 60 (15–60). Cut a silent turn with no tool running so its work can be tried again.
- `duties.long_turn_minutes` = 240 (60–720). Flag a turn that has run this long.

**Admission**

The rules of the project asking for a place apply to its request. A first check can start even under CPU load. Quick checks skip the load test. The larger of the two RAM reserves applies. For checks and products the package estimate is a floor on the memory reserved. The shared lease cannot be changed in a project.

- `admission.cores_per_run` = 6 (6–64). Divide the core count by this to limit concurrent checks.
- `admission.start_seconds` = 180 (180–900). Separate starts while other checks run.
- `admission.load_per_core` = 0.66 (0.1–0.66). Hold additional full checks at this one-minute load per core.
- `admission.reserve_percent` = 25 (25–50). Leave this share of RAM free for the system.
- `admission.reserve_mib` = 4096 (4096–16384). Leave at least this much RAM free for the system.
- `admission.session_mib` = 10 (10–128). Reserve this much RAM per session.
- `admission.initial_mib` = 1024 (1024–16384). Reserve this much RAM before enough runs have been measured.
- `admission.samples` = 20 (10–50). Require this many measurements before estimating memory.
- `admission.history` = 200 (100–500). Look back this many measurements for each kind of run.
- `admission.percentile` = 95 (95–100). Estimate RAM from this percentile of measured peaks.
- `admission.promote_minutes` = 15 (15–60). Move a waiting request up one class after each interval.
- `admission.wait_seconds` = 30 (30–60). Forget a waiting request that has not renewed within this time.
- `admission.renew_seconds` = 20 (10–25). Renew a waiting request when this much time remains.
- `admission.lease_hours` = 24 (24–48). Machine only. All projects read the last grant time from the same lease duration.

**Supervisor checks**

The first check of each UTC day makes the backup and runs cleanup. The first check of each week reports the previous week, Monday to Sunday.

- `hours.environment_minutes` = 60 (15–60). Check the environments of running processes for exposed secrets.
- `hours.night_minutes` = 30 (5–120). Check whether the daily backup and cleanup are due.
- `hours.checks_minutes` = 30 (5–120). Check whether the weekly report on test times is due.
- `hours.save_minutes` = 10 (5–30). Save work that roles have not committed.

**What is kept**

Cleanup uses the existing `retention_days` in `project.yaml` unless this project sets `kept.retention_days`. The limits on excerpts leave the full records and referenced texts intact.

- `kept.copies` = 7 (3–31). Keep this many daily database copies.
- `kept.call_days` = 30 (30–365). Keep calls and their results for at least this many days.
- `kept.retention_days` = 90 (1–3650). Initial cleanup age in days. A project override takes precedence over project.yaml.
- `kept.orphan_hours` = 24 (24–720). Keep unfinished temporary files and workspaces at least this long.
- `kept.event_page` = 500 (50–2000). Read events in batches of this many. All events stay in the store.
- `kept.evidence_characters` = 6000 (100–6000). Send a reference instead of request evidence at this length.
- `kept.bus_messages` = 50000 (10000–100000). Rotate the bus log above this count when quiet.
- `kept.service_log_lines` = 20 (1–20). Include this many recent log lines when dsh or the bus fails.
- `kept.log_lines` = 40 (1–200). Take this many lines from the end of a check log.
- `kept.log_characters` = 6000 (100–6000). Limit the redacted check log excerpt to this many characters.
- `kept.repair_tokens` = 100000 (10000–200000). Start a repair in a fresh conversation above this size.
- `kept.idle_minutes` = 5 (1–60). Close an unused session after this long, keeping its conversation.

## Commands

`mstack --help` lists the commands, and `mstack <command> --help` says the forms of one. The list below names who mainly runs each; the exact callers of each form are in its contract, under `src/core/program/contracts/`. A role runs its commands as tools of its session, and a command that is not of its role is refused.

**The owner, on the machine**
- `init`, `setup`, `supervise`, `notifier`, `rebuild`, `retire`, `cleanup`, `capabilities`.
- `account add`, `account pool`, `account limit`, `account use`, `account model`, `account check`; and to read, `account list`, `account providers`, `account report`, `account status`.
- `record check`, `events`, `telemetry digest`, `session show`.

**The owner's chat** (the controller)
- `controller here`, `inbox`, `wait`, `status`, `progress`, `board`, `guide`.
- `request draft`, `request confirm`, `request withdraw`, `request accept`, `request return`.
- `answer`, `product reply`, `product close`, `release approve`, `infrastructure read`.

**The CTOs**
- `open`, `direct`, `abandon`, `flag settle`, `runbook run`, `record log`, `events`; and `submit`, `check` and `serve` for a small change that a CTO writes itself.
- `request take` and `request done` (the general CTO).
- `research ask`, `ask-owner`, `notify-owner`; `product ask` (the general CTO and a line CTO).
- `architecture ask`, `architecture read`, `architecture decide`, `architecture drop`; `architecture move` and `release propose` (the infrastructure CTO).

**The other roles**
- A writer and the documenter: `submit`, `check`, `serve`. A reviewer: `review`, `check`, `serve`.
- A researcher: `research answer`. An architect: `architecture submit`, `architecture read`, `research ask`, `product ask`. The product role: `product answer`, `research ask`. The operator: `runbook report`.

**Every role**
- `send`, `pending give`, `pending later`, `pending done`, `pending drop`, `pending list`, `record get`, `record list`, `record put`, `status`, `account status`, `brief`.

**Only the supervisor**
- `merge`: it queues a change whose review and checks passed and runs the queue. No role approves a change.

Two forms of 2.0.3 are gone: `architecture confirm`, and `merge <change>` run by a CTO. `architecture read` is new: a CTO or the architect asks for each reader of an architecture.

## Changing an instruction for one project

Each role's instruction is one file, `guidance/roles/<role>.md`, and each guide one file under `guidance/work/`. `guidance/guides.yaml` says which guides each role sees.

A file with the same name under `~/.mstack/instructions/<project>/roles/`, `~/.mstack/instructions/<project>/work/`, or `~/.mstack/instructions/<project>/guides.yaml` replaces the packaged one whole, for that project. A replaced file that cannot be read as a template or names a slot unknown to that role is refused when it is read, with the file name and any unknown slot. The controller's own instruction says which files a project replaces.

`npm run texts`, in the repository of mstack, prints warnings about the instructions: a command that a text cites and that does not exist or that the role may not run, a text that grew past the size of its kind, and a term of the earlier vocabulary. It always exits 0.

## Reading what a role did

`mstack session show <role address or session id> [--last <n>]`, from the owner's chat, prints one session step by step: what the role was given, each tool call with its arguments, each result, each answer, and the tokens of each turn. It only reads, and nothing leaves the computer.
