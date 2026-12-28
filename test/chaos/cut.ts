import { Effect, Layer } from "effect"
import { execFileSync, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"
import type { Caller } from "../../src/core/program/caller.ts"
import { Uuid } from "../../src/core/schema/ids.ts"
import { markWhatWasCut } from "../../src/core/state/recover.ts"
import { Store } from "../../src/core/services/store.ts"
import { Workspaces } from "../../src/core/services/workspaces.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { finishIntents } from "../../src/programs/rebuild/intents.ts"
import type { World } from "../support/world.ts"
import { layerOfTeam, placeOf } from "./layer.ts"

// A program is run whole once, and then again from the same folder for each thing that it leaves outside of itself, killed
// just before that thing. After each kill comes what the supervisor does when it starts, and then whoever called it calls
// again. All of them have to leave the same as the one that nobody killed.

export interface Asked {
  readonly program: string
  readonly word: string
  readonly caller: Caller
  readonly given: Readonly<Record<string, unknown>>
  readonly id: Uuid
  readonly project: string
  readonly mstackHome: string
}
export type Call = Pick<Asked, "caller" | "given" | "program"> & { readonly word?: string }

const copy = (from: string, to: string) => execFileSync("cp", [process.platform === "darwin" ? "-Rcp" : "-Rp", from, to])

export const inWorld = <A, E, R>(world: World, work: Effect.Effect<A, E, R>) =>
  work.pipe(Effect.provide(layerOfTeam.pipe(Layer.provideMerge(placeOf(world)), Layer.provideMerge(layerSystem)), { local: true })) as Effect.Effect<A, E>

/** What a kill may change and means the same. */
const plain = (text: string) =>
  text
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "<time>")
    .replace(/\b[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g, "<id>")
    .replace(/\b[0-9a-f]{40}([0-9a-f]{24})?\b/g, "<hash>")
    .replace(/\b[0-9a-f]{10,12}\b/g, "<hash>")
    .replace(/\bb-\d{4}\b/g, "<batch>")

/** All of them take many minutes, so the run of all the tests tries some of each program, with the first and the last. */
export const triesAll = process.env["MSTACK_TEST_STEPS_ALL"] !== undefined
const most = triesAll ? Number.POSITIVE_INFINITY : 7
const some = <A>(all: ReadonlyArray<A>) => {
  if (all.length <= most) return all.map((_, at) => at)
  return Array.from({ length: most }, (_, at) => Math.round((at * (all.length - 1)) / (most - 1)))
}

const tables = ["change", "submission", "review", "approval", "outbox", "direction", "duty_state", "flag", "intent", "session", "inbox"] as const

export const makeCuts = (world: World) => {
  const { mstackHome, project } = world
  const kept = `${world.root}/kept`
  const keptHome = `${world.root}/kept home`
  const git = (folder: string, ...args: ReadonlyArray<string>) =>
    execFileSync("git", ["-C", folder, ...args], { env: world.env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

  const giveBack = () => {
    rmSync(project, { recursive: true, force: true, maxRetries: 5 })
    copy(kept, project)
    rmSync(mstackHome, { recursive: true, force: true, maxRetries: 5 })
    copy(keptHome, mstackHome)
  }

  const start = (call: Call, id: string, env: Readonly<Record<string, string>> = {}) => {
    const asked: Asked = { word: "only", ...call, id: Uuid.make(id), project, mstackHome }
    const its = spawnSync(process.execPath, [...(Object.keys(env).length === 0 ? [] : ["--import", join(import.meta.dirname, "kill-at.ts")]), join(import.meta.dirname, "one-program.ts")], {
      cwd: project,
      env: { ...world.env, ...env, MSTACK_TEST_CALL: JSON.stringify(asked) },
      encoding: "utf8"
    })
    return { code: its.status, signal: its.signal, says: `${its.stdout}${its.stderr}` }
  }
  /** As one that nobody kills. */
  const run = (call: Call) => {
    const its = start(call, randomUUID())
    if (its.code !== 0) throw new Error(`${call.program} ended with ${its.code}: ${its.says}`)
    return its.says
  }

  /** What is there after it, with no times and no ids. */
  const look = (without: ReadonlyArray<string>) =>
    inWorld(world, Effect.gen(function*() {
      const store = yield* Store
      const rows: Record<string, ReadonlyArray<string>> = {}
      for (const table of tables) {
        const all = yield* store.rows(table)
        rows[table] = all.map((row) => plain(JSON.stringify(row))).sort()
      }
      const records = git(project, "ls-tree", "-r", "--name-only", "mstack/records").split("\n")
      return {
        rows,
        records: Object.fromEntries(records.map((path) => [path, plain(git(project, "show", `mstack/records:${path}`))])),
        // The one of the records is only for a person to read, and the next write brings it up
        notCommitted: git(project, "status", "--porcelain"),
        refs: git(project, "for-each-ref", "--format=%(refname)").split("\n"),
        ofTheComputer: plain(readFileSync(join(mstackHome, "projects.yaml"), "utf8")),
        base: git(project, "log", "--first-parent", "--format=%s", "main").split("\n"),
        // The one of a run of the checks that was cut goes with the next run
        workspaces: readdirSync(join(project, ".mstack", "workspaces")).filter((name) => !name.startsWith("check-")).sort(),
        problems: git(project, "fsck", "--no-dangling", "--no-progress")
      }
    })).pipe(Effect.map((all) => {
      const its = Object.fromEntries(Object.entries(all).filter(([part]) => !without.includes(part))) as unknown as typeof all
      return { ...its, rows: Object.fromEntries(Object.entries(its.rows).filter(([table]) => !without.includes(table))) }
    }))

  /** What the supervisor does when it starts, for what a program left. */
  const recover = inWorld(world, Effect.gen(function*() {
    yield* finishIntents(yield* Store)
    yield* markWhatWasCut
    yield* (yield* Workspaces).repair
  }))

  /**
   * `again`: whether whoever called it has to call again, when what is there after the recovery does not say that it was done.
   * `without`: the tables, or the parts of what is there, that a kill may leave with more, as the attempts of a batch.
   */
  const everyStep = Effect.fnUntraced(function*(call: Call, { again, before = () => {}, without = [] }: {
    readonly again: Effect.Effect<boolean, unknown, any>
    readonly before?: () => void
    readonly without?: ReadonlyArray<string>
  }) {
    before()
    renameSync(project, kept)
    copy(kept, project)
    copy(mstackHome, keptHome)
    const list = `${world.root}/steps`
    const id = randomUUID()
    const whole = start(call, id, { MSTACK_TEST_STEPS: list })
    if (whole.code !== 0) return yield* Effect.die(new Error(`${call.program} ended with ${whole.code}: ${whole.says}`))
    const steps = readFileSync(list, "utf8").trimEnd().split("\n")
    rmSync(list)
    // It also marks the sessions that were in a turn, whoever was killed
    yield* recover
    const wanted = yield* look(without)
    const wrong: Array<string> = []
    // Even the short run kills a merge before admission and between admission and its notice.
    const queue = steps.indexOf("insert approval")
    const cuts = new Set(some(steps))
    if (queue !== -1) {
      cuts.add(queue)
      const notice = steps.indexOf("insert outbox", queue + 1)
      if (notice !== -1) cuts.add(notice)
    }
    for (const at of cuts) {
      const what = steps[at]!
      giveBack()
      const cut = start(call, id, { MSTACK_TEST_STEPS: list, MSTACK_TEST_KILL_AT: String(at + 1) })
      const says = yield* Effect.gen(function*() {
        // What it has to wait for changes the count by one or two, so a last one may not be there
        if (cut.signal !== "SIGKILL" && cut.code !== 0) return [`it was not killed there, and it ended with ${cut.code}: ${cut.says}`]
        yield* recover
        if (yield* inWorld(world, again)) {
          const its = start(call, id)
          if (its.code !== 0) return [`called again it ended with ${its.code}: ${its.says}`]
        }
        const now = yield* look(without)
        return differences(wanted, now)
      }).pipe(Effect.catchCause((cause) => Effect.succeed([String(cause)])))
      wrong.push(...says.map((one) => `killed before ${at + 1} of ${steps.length} (${what.replaceAll(project, "")}): ${one.slice(0, 700)}`))
    }
    giveBack()
    for (const folder of [kept, keptHome]) rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
    // As it is after the program, for the next one
    run(call)
    return { steps, wrong }
  })

  /** Killed at the first thing for which `is` says so, with nothing after it. Gives whether there was one. */
  const killedAt = (call: Call, is: (step: string, before: ReadonlyArray<string>) => boolean) => {
    const list = `${world.root}/steps`
    renameSync(project, kept)
    copy(kept, project)
    copy(mstackHome, keptHome)
    start(call, randomUUID(), { MSTACK_TEST_STEPS: list })
    const steps = readFileSync(list, "utf8").trimEnd().split("\n")
    rmSync(list)
    giveBack()
    for (const folder of [kept, keptHome]) rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
    const at = steps.findIndex((step, at) => is(step, steps.slice(0, at)))
    return at >= 0 && start(call, randomUUID(), { MSTACK_TEST_STEPS: list, MSTACK_TEST_KILL_AT: String(at + 1) }).signal === "SIGKILL"
  }

  return { run, start: (call: Call) => start(call, randomUUID()), killedAt, everyStep, git, exists: (...path: ReadonlyArray<string>) => existsSync(join(project, ...path)) }
}

const differences = (wanted: unknown, now: unknown, at = ""): ReadonlyArray<string> => {
  if (JSON.stringify(wanted) === JSON.stringify(now)) return []
  if (wanted === null || now === null || typeof wanted !== "object" || typeof now !== "object" || Array.isArray(wanted)) {
    return [`${at} is ${JSON.stringify(now)} and not ${JSON.stringify(wanted)}`]
  }
  const all = new Set([...Object.keys(wanted), ...Object.keys(now)])
  return [...all].flatMap((key) => differences((wanted as Record<string, unknown>)[key], (now as Record<string, unknown>)[key], `${at}/${key}`))
}
