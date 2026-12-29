import { Clock, Effect, Exit, Layer, Option } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../program/place.ts"
import { rankOf } from "../duties/items/rank-of.ts"
import type { Address } from "../schema/address.ts"
import { priorities } from "../schema/duties.ts"
import { packagesOf } from "../infrastructure/packages.ts"
import { Refused, Unavailable } from "../schema/errors.ts"
import { Text } from "../schema/ids.ts"
import type { ChangeName, Commit, Suite, TreeKey } from "../schema/ids.ts"
import type { MstackYaml } from "../schema/records/mstack-yaml.ts"
import type { CheckResultRow, SubmissionRow } from "../schema/tables/index.ts"
import { Admission } from "../services/admission.ts"
import type { Admitted } from "../services/admission.ts"
import { Files, Git, Locks, Processes } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Stages } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import type { ProjectWrites } from "../services/store.ts"
import { Checks, Sandbox, Tree } from "../services/tree.ts"
import type { Checked, CheckOrder, MergeWithBase, TreeError } from "../services/tree.ts"
import { settingsOf } from "../settings.ts"
import { announceAll } from "./announce.ts"
import { noteNoQuick, noteUnstable } from "./after-run.ts"
import { checksFor } from "./check-yaml.ts"
import { differences } from "./folder.ts"
import { copyPrepared, orUnavailable, prepareFor } from "./prepared.ts"
import type { PlaceToRun } from "./prepared.ts"
import { makeRunFolder, removeLeft, runIn } from "./run-folder.ts"
import type { Ran, Target, Tools } from "./run-folder.ts"
import { tailOf } from "./tail.ts"
import { toolVersions } from "./tree.ts"

/** What one attempt gave, before it is written. */
interface Outcome {
  readonly ran: Ran
  readonly passed: boolean
  /** The files that git tracks and the command changed. */
  readonly changed: ReadonlyArray<string>
}

const changedFiles = (files: ReadonlyArray<string>) =>
  new Refused({
    rule: "changed-files",
    says: `the checks changed files that git tracks: ${files.slice(0, 20).join(", ")}${files.length > 20 ? ` and ${files.length - 20} more` : ""}`,
    satisfy: "What was checked is then not what enters. Commit what they write, or make them write where git ignores it"
  })

const make = Effect.gen(function*() {
  const place = yield* Place
  const git = yield* Git
  const files = yield* Files
  const processes = yield* Processes
  const locks = yield* Locks
  const records = yield* Records
  const store = yield* Store
  const stages = yield* Stages
  const admission = yield* Admission
  const tree = yield* Tree
  const project = (yield* place.project).path
  // Only inside dsh. Whoever builds this layer there gives it
  const sandbox = Option.getOrUndefined(yield* Effect.serviceOption(Sandbox))
  const { mstackHome } = place
  const packages = Effect.flatMap(place.project, ({ name }) => packagesOf(records, files, mstackHome, name)).pipe(
    Effect.catchTag("Misused", (error) => Effect.fail(new Unavailable({ needs: "the project", says: error.message })))
  )
  const tools: Tools = { git, files, processes, locks, store, sandbox, project, mstackHome, packages, env: place.env }
  const versions = toolVersions.pipe(Effect.provideService(Place, place), Effect.provideService(Files, files))
  const logs = join(project, ".mstack", "logs", "checks")

  const last = (tree_key: TreeKey, suite: Suite) =>
    store.row("check_result", { tree_key, suite, state: { in: ["passed", "failed"] } }, { order: ["-attempt"] })

  /**
   * The failure that has no second try, because its run was cut before it. A run ends with a pass or with two failures, and
   * one that was interrupted is no result.
   */
  const failedOnce = Effect.fnUntraced(function*(tree_key: TreeKey, suite: Suite) {
    const results = yield* store.rows("check_result", { tree_key, suite, state: { in: ["passed", "failed"] } }, { order: ["attempt"] })
    const failures = results.slice(results.findLastIndex(({ state }) => state === "passed") + 1)
    return failures.length % 2 === 1 ? failures.at(-1) : undefined
  })

  // -------------------------------------------------------------- the changes that a result is of

  /** The last submission of each open change that has this. */
  const submissions = Effect.fnUntraced(function*(where: Partial<Pick<SubmissionRow, "commit" | "quick_key" | "full_key">>) {
    const found = yield* store.rows("submission", where)
    const current = yield* Effect.forEach(found, Effect.fnUntraced(function*(row) {
      const newest = yield* store.row("submission", { change: row.change }, { order: ["-number"] })
      const change = yield* store.row("change", { name: row.change })
      return newest?.number === row.number && change?.state === "open" ? [row] : []
    }))
    return current.flat()
  })

  const write = (changes: ReadonlyArray<ChangeName>, body: (tx: ProjectWrites) => Effect.Effect<unknown, Unavailable>) =>
    announceAll({ stages, store }, changes, body)

  /** What the full checks of a submission are about: the base of this moment, or that there is no merge with it. */
  const noteBase = Effect.fnUntraced(function*(commit: Commit, now: Pick<SubmissionRow, "full_key" | "conflict">) {
    const rows = (yield* submissions({ commit })).filter((row) =>
      row.full_key !== now.full_key || JSON.stringify(row.conflict) !== JSON.stringify(now.conflict)
    )
    yield* Effect.forEach(rows, ({ change, number }) =>
      write([change], (tx) => tx.update("submission", { change, number }, now)), { discard: true })
  })

  // -------------------------------------------------------------- one attempt

  const attempt = Effect.fnUntraced(function*(
    order: CheckOrder,
    { base, key, target, yaml }: { readonly base: Commit; readonly key: TreeKey; readonly target: Target; readonly yaml: MstackYaml },
    admitted: Admitted
  ) {
    const { suite } = order
    const row = yield* store.transaction((tx) =>
      Effect.gen(function*() {
        const before = yield* tx.row("check_result", { tree_key: key, suite }, { order: ["-attempt"] })
        const number = (before?.attempt ?? 0) + 1
        const started: CheckResultRow = {
          tree_key: key,
          suite,
          attempt: number,
          asked_by: order.asked_by as CheckResultRow["asked_by"],
          state: "running",
          exit_code: null,
          log_path: Text.make(join(logs, `${key.slice(0, 12)}-${suite}-${number}.log`)),
          seconds: null,
          started_at: tx.at,
          ended_at: null
        }
        yield* tx.insert("check_result", started)
        yield* tx.event({ actor: "check", kind: "check.started", subject: key, data: { tree_key: key, suite, attempt: number } })
        return started
      })
    )
    const log = row.log_path!
    const say = (text: string) => files.append(log, `mstack: ${text}\n`)

    const end = (state: "passed" | "failed" | "interrupted", ran: Ran | undefined) =>
      Effect.gen(function*() {
        const changes = [...(yield* submissions({ quick_key: key })), ...(yield* submissions({ full_key: key }))]
        const ended = { state, exit_code: ran?.exitCode ?? null, seconds: ran?.seconds ?? null } as const
        const at = new Date(yield* Clock.currentTimeMillis).toISOString() as NonNullable<CheckResultRow["ended_at"]>
        yield* write(changes.map(({ change }) => change), (tx) =>
          Effect.gen(function*() {
            yield* tx.update("check_result", { tree_key: key, suite, attempt: row.attempt }, { ...ended, ended_at: at })
            yield* tx.event({
              actor: "check",
              kind: "check.ended",
              subject: key,
              data: { tree_key: key, suite, attempt: row.attempt, state, seconds: ended.seconds ?? 0 }
            })
          }))
        return { ...row, ...ended, ended_at: at } satisfies CheckResultRow
      })

    const work = Effect.scoped(Effect.gen(function*() {
      yield* files.makeFolder(logs, 0o700)
      yield* files.write(log, "")
      yield* say(`execution policy (if run): ${suite} suite: no sandbox; prepare: ${sandbox === undefined ? "no sandbox" : "dsh sandbox"}`)
      const run: PlaceToRun = { log, portBase: admitted.port_base ?? undefined, used: admitted.used }
      const installed = yield* versions
      // A trial cannot supply the prepared folder of a later official run.
      const inputs = { ...target, base, of: order.commit, versions: order.own ? { trial: key, installed } : installed }
      const prepared = yield* prepareFor(tools, yaml, inputs, Effect.succeed(run))
      if (prepared?._tag === "Failed") {
        yield* say(`\`prepare\` failed, so the checks did not run: ${yaml.prepare}`)
        return { ran: prepared.ran, passed: false, changed: [] } satisfies Outcome
      }
      const folder = yield* makeRunFolder(tools, target)
      if (prepared !== undefined) yield* copyPrepared(files, prepared.folder, folder.clone).pipe(Effect.provideService(Store, store))
      const minutes = yaml.checks.timeout_minutes
      const [ran, problems] = yield* Effect.all([
        runIn({ ...tools, sandbox: undefined }, folder, { ...run, command: yaml.checks[suite]!, minutes }),
        suite === "full" ? records.check(target.tree) : Effect.succeed([])
      ], { concurrency: 2 })
      yield* admitted.used(ran.peak)
      if (ran.exitCode === null) yield* say(`they did not end in ${minutes} minutes, the \`timeout_minutes\` of mstack.yaml`)
      for (const { record, refused } of problems) yield* say(`record check: ${record}: ${refused.message}`)
      const changed = yield* differences(tools, folder.clone, target.tree)
      if (changed.length > 0) yield* say(changedFiles(changed).message)
      return { ran, passed: ran.exitCode === 0 && problems.length === 0 && changed.length === 0, changed } satisfies Outcome
    }))

    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function*() {
        const outcome = yield* restore(work).pipe(
          // Whatever stops it in the middle, it is not a result
          Effect.onExit((exit) => Exit.isSuccess(exit) ? Effect.void : Effect.ignore(end("interrupted", undefined)))
        )
        return { row: yield* end(outcome.passed ? "passed" : "failed", outcome.ran), changed: outcome.changed }
      })
    )
  })

  // -------------------------------------------------------------- a run: one attempt, or two

  const classOf = ({ merged, suite }: CheckOrder) =>
    merged ? priorities.merge : suite === "quick" ? priorities.review : priorities.fullChecks

  /** The rows of runs that were killed. Nobody has the lease of the key but us, so nobody is running them. */
  const closeCut = (tree_key: TreeKey, suite: Suite) =>
    store.transaction((tx) =>
      Effect.gen(function*() {
        for (const { attempt } of yield* tx.rows("check_result", { tree_key, suite, state: "running" })) {
          yield* tx.update("check_result", { tree_key, suite, attempt }, { state: "interrupted", ended_at: tx.at })
          yield* tx.event({ actor: "check", kind: "check.ended", subject: tree_key, data: { tree_key, suite, attempt, state: "interrupted", seconds: 0 } })
        }
      })
    )

  const answer = (row: CheckResultRow, before: boolean, yaml: MstackYaml): Effect.Effect<Checked> =>
    Effect.gen(function*() {
      const tail = row.state === "failed" && row.log_path !== null
        ? yield* tailOf(files, row.log_path, settingsOf(yaml).kept).pipe(Effect.catchTag("FileFailed", () => Effect.succeed("the log is no longer there")))
        : undefined
      return { _tag: "Ended", key: row.tree_key, row, before, tail } as const
    })

  /** What a person would do with several runs in hand. The result is already written, so a fault here is only told. */
  const lookBack = (order: CheckOrder, unstable: CheckResultRow | undefined) =>
    Effect.gen(function*() {
      if (unstable !== undefined) {
        const [submitted] = yield* store.rows("submission", { commit: order.commit })
        const change = submitted === undefined ? undefined : yield* store.row("change", { name: submitted.change })
        yield* noteUnstable({ store, files, records }, unstable, change?.line)
      }
    }).pipe(
      Effect.provideService(Records, records),
      Effect.provideService(Stages, stages),
      Effect.catch((error) => Effect.logWarning(`what these runs say together was not written: ${error.message}`))
    )

  /** The item of its change says how soon it goes. A batch has none, and what cannot be read holds no run: it is the last of its class. */
  const rankFor = (commit: Commit, by = "supervisor") =>
    Effect.gen(function*() {
      const submitted = yield* store.row("submission", { commit }, { order: ["-at"] })
      // A writer looks at its own before it submits
      if (submitted === undefined && by === "supervisor") return {}
      const change = yield* store.row("change", submitted === undefined ? { writer: by as Address, state: "open" } : { name: submitted.change })
      if (change?.item == null) return {}
      const items = (yield* records.list("backlog")).map(({ value: { header } }) => header)
      const item = items.find(({ id }) => id === change.item)
      return item === undefined ? {} : rankOf(item, items)
    }).pipe(Effect.catch((error) => Effect.as(Effect.logWarning(`the item of ${commit} is not known: ${error.message}`), {})))

  const twice = Effect.fnUntraced(function*(order: CheckOrder, about: Parameters<typeof attempt>[1]) {
    const admitted = yield* admission.wait({ purpose: "check", class: classOf(order), ...(order.suite === "quick" && { quick: true as const }), ...yield* rankFor(order.commit, order.asked_by) })
    // Before it runs: whoever asks again after a cut finds the result, and nobody would say it then
    if (!order.own && order.suite === "full" && about.yaml.checks.quick === undefined) {
      yield* noteNoQuick(store).pipe(Effect.provideService(Records, records), Effect.provideService(Stages, stages), Effect.catch((error) => Effect.logWarning(`that there are no quick checks was not said: ${error.message}`)))
    }
    // It runs once more by itself before anybody is told. When the first try was of a run that was cut, this is that one more
    const left = yield* failedOnce(about.key, order.suite)
    const first = left === undefined ? yield* attempt(order, about, admitted) : undefined
    const failed = left ?? (first?.row.state === "failed" ? first.row : undefined)
    const { changed, row } = first !== undefined && failed === undefined ? first : yield* attempt(order, about, admitted)
    if (!order.own) yield* lookBack(order, row.state === "passed" ? failed : undefined)
    if (changed.length > 0) return yield* changedFiles(changed)
    return yield* answer(row, false, about.yaml)
  })

  const merge = (order: CheckOrder): Effect.Effect<MergeWithBase, TreeError> =>
    order.suite === "full" && order.merged !== true
      ? tree.withBase(order.commit)
      : Effect.gen(function*() {
        return { _tag: "Clean", base: yield* tree.base, tree: (yield* git.treeOf(project, order.commit)) as Commit } as const
      })

  const run = Effect.fnUntraced(function*(order: CheckOrder) {
    const { suite } = order
    const merged = yield* merge(order)
    const aboutBase = suite === "full" && order.merged !== true
    if (merged._tag === "Conflict") {
      const [first = "", ...rest] = merged.files
      if (!order.own) yield* noteBase(order.commit, { full_key: null, conflict: { base: merged.base, files: [first, ...rest] } })
      return merged satisfies Checked
    }
    const { base } = merged
    const selected = yield* checksFor({ git, project, records }, order.commit, order)
    const { yaml } = selected
    const key = yield* tree.key(merged.tree, suite, selected)
    if (aboutBase && !order.own) yield* noteBase(order.commit, { full_key: key, conflict: null })
    const target: Target = aboutBase
      ? { _tag: "Merged", parents: [base, order.commit], tree: merged.tree }
      : { _tag: "Commit", commit: order.commit, tree: merged.tree }

    const known = Effect.gen(function*() {
      const row = order.again === true ? undefined : yield* last(key, suite)
      return row?.state === "passed" ? yield* answer(row, true, yaml) : undefined
    })
    const before = yield* known
    if (before !== undefined) return before

    const lease = `check/${suite}/${key}`
    const asked = yield* Clock.currentTimeMillis
    while (true) {
      const mine = yield* Effect.scoped(Effect.gen(function*() {
        const free = yield* store.lease(lease, "1 minute").pipe(
          Effect.as(true),
          Effect.catchTag("LeaseTaken", () => Effect.succeed(false))
        )
        if (!free) return undefined
        const meanwhile = yield* known
        if (meanwhile !== undefined) return meanwhile
        yield* closeCut(key, suite)
        yield* removeLeft(tools)
        return yield* twice(order, { base, key, target, yaml })
      }))
      if (mine !== undefined) return mine
      // Somebody else is running it: its result is ours, once it is one. If they were killed, their lease ends by itself
      yield* Effect.raceFirst(
        store.waitFor(Effect.map(store.row("lease", { name: lease }), (row) => row === undefined ? true : undefined)),
        Effect.sleep("5 seconds")
      )
      const theirs = yield* last(key, suite)
      const running = yield* store.row("lease", { name: lease })
      if (running !== undefined || theirs?.ended_at == null || Date.parse(theirs.ended_at) < asked) continue
      // One failure is no result yet: they were stopped before the second try, and it is ours to run
      if (theirs.state === "passed" || (yield* failedOnce(key, suite)) === undefined) return yield* answer(theirs, false, yaml)
    }
  })

  const prepared = Effect.fnUntraced(function*(commit: Commit) {
    const { yaml } = yield* checksFor({ git, project, records }, commit)
    if (yaml.prepare === undefined) return undefined
    const base = yield* tree.base
    const log = join(logs, `prepare-${randomUUID().slice(0, 8)}.log`)
    return yield* Effect.scoped(Effect.gen(function*() {
      const target = { _tag: "Commit", commit, tree: yield* git.treeOf(project, commit), base, of: commit, versions: yield* versions } as const
      const made = yield* prepareFor(tools, yaml, target, Effect.gen(function*() {
        const admitted = yield* admission.wait({ purpose: "check", class: priorities.review, ...yield* rankFor(commit) })
        yield* files.makeFolder(logs, 0o700)
        return { log, portBase: admitted.port_base ?? undefined, used: admitted.used }
      }))
      if (made?._tag === "Failed") return yield* orUnavailable(files, log, yaml.prepare!, yaml)
      return made?.folder
    }))
  })

  return Checks.of({ run, last, prepared })
})

/** `Checks`. In dsh, `Sandbox` has to be among what it is built with: without it a run has none, and says so. */
export const layerChecks = Layer.effect(Checks, make)
