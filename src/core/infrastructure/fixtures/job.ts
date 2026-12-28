import { it } from "@effect/vitest"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { pass } from "../../../../test/support/clock.ts"
import { defaultProject } from "../../../../test/support/world.ts"
import infrastructure from "../../../programs/infrastructure.ts"
import { ownerSaid } from "../../architectures/fixtures/method.ts"
import type { Caller } from "../../program/caller.ts"
import { execute } from "../../program/execute.ts"
import { traceOf } from "../../program/trace.ts"
import { Uuid } from "../../schema/ids.ts"
import { Files, Processes } from "../../services/platform.ts"
import { Store } from "../../services/store.ts"
import { Computer, layerTeam } from "../../stages/fixtures/team.ts"
import type { TeamOptions } from "../../stages/fixtures/team.ts"
import { evidenceBranch } from "../evidence.ts"
import type { evidenceNames } from "../evidence.ts"
import type { ReadingPart } from "../read.ts"

// What a job of production writes, and `infrastructure read` after it.

export const test = (name: string, body: Effect.Effect<unknown, unknown, any>, more: TeamOptions["world"] = {}) =>
  it.effect(name, () =>
    (body as Effect.Effect<unknown>).pipe(
      Effect.provide(layerTeam({ realRecords: true, world: { project: { ...defaultProject, lines: ["web", "api"] }, records: ownerSaid, ...more } }) as any)
    ) as Effect.Effect<unknown>, 90_000)

/** A minute of the day of the tests, before the first reading. */
export const morning = (minute: number) => `2026-12-23T09:${String(minute).padStart(2, "0")}:00.000Z`

export type Lines = Readonly<Partial<Record<(typeof evidenceNames)[number], ReadonlyArray<object | string>>>>

/** A commit of the branch, as the job of a provider makes it: with git, and nothing of mstack. */
export const jobWrites = Effect.fnUntraced(function*(all: Lines, repo?: string) {
  const { env, home, project } = yield* Computer
  const files = yield* Files
  const processes = yield* Processes
  const folder = `${home}/job-${randomUUID()}`
  const git = (...args: ReadonlyArray<string>) => processes.run("git", ["-C", folder, ...args], { cleanEnv: true, env })
  yield* processes.run("git", ["init", "--quiet", "--initial-branch", evidenceBranch, folder], { cleanEnv: true, env })
  yield* git("remote", "add", "origin", repo ?? project)
  for (const [name, lines] of Object.entries(all)) {
    yield* files.write(`${folder}/${name}`, `${lines.map((one) => (typeof one === "string" ? one : JSON.stringify(one))).join("\n")}\n`)
  }
  yield* git("add", "--all")
  yield* git("commit", "--quiet", "-m", "What happened")
  const { exitCode, stderr } = yield* git("push", "--quiet", "--force", "origin", `HEAD:refs/heads/${evidenceBranch}`)
  if (exitCode !== 0) return yield* Effect.die(stderr)
})

/** With the format of people it gives the text, and else what the program answers. */
export const runs = Effect.fnUntraced(function*({ caller = { _tag: "Supervisor" }, format = "json", only }: { readonly caller?: Caller; readonly format?: "json" | "text"; readonly only?: ReadingPart } = {}) {
  const requestId = Uuid.make(randomUUID())
  const parts: Array<string> = []
  yield* execute(infrastructure, {
    word: "read",
    given: only === undefined ? {} : { only },
    call: { caller, requestId },
    format,
    repeatable: false,
    trace: traceOf({ requestId, program: "infrastructure", startedAt: performance.now() }, {}),
    warn: () => Effect.void
  }, (text) => Effect.sync(() => void parts.push(text))) as Effect.Effect<unknown, { readonly _tag: string }, any>
  return (format === "json" ? JSON.parse(parts.join("")) : parts.join("")) as any
})
export const reads = Effect.andThen(pass("1 minute"), Effect.suspend(() => runs()))

export const flags = Effect.flatMap(Store, (store) => store.rows("flag", {}, { order: ["at"] }))
/** All that anybody gets: the flags, their texts and the messages. */
export const said = Effect.gen(function*() {
  const store = yield* Store
  const texts = yield* Effect.forEach(yield* flags, (one) => store.readText({ path: one.text_path, sha256: one.text_sha256 }))
  return `${texts.join("\n")}\n${JSON.stringify(yield* store.rows("outbox"))}\n${JSON.stringify(yield* store.rows("infra_event"))}`
})
/** A key of nobody, that looks like one. */
export const token = `ghp_${"a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"}`
