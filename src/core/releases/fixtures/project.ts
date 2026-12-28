import { Clock, Context, Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { now, pass } from "../../../../test/support/clock.ts"
import { layerPlatform } from "../../../../test/support/platform.ts"
import { defaultProject } from "../../../../test/support/world.ts"
import { layerPost } from "../../../platform/post.ts"
import release from "../../../programs/release.ts"
import { infra, ownerSaid, stageText, targetText } from "../../architectures/fixtures/method.ts"
import { one } from "../../architectures/fixtures/programs.ts"
import type { Caller } from "../../program/caller.ts"
import type { AnyProgram } from "../../program/contract.ts"
import { execute } from "../../program/execute.ts"
import { traceOf } from "../../program/trace.ts"
import { decisionHash, itemOf } from "../../owner/marks.ts"
import { printYaml } from "../../schema/codec.ts"
import { DatedId, Uuid } from "../../schema/ids.ts"
import type { Release } from "../../schema/records/release.ts"
import { Files } from "../../services/platform.ts"
import { Records } from "../../services/records.ts"
import { Store } from "../../services/store.ts"
import { Computer, itemFile, layerTeam } from "../../stages/fixtures/team.ts"
import { sendingPath } from "../sending.ts"
import { otherSide, testKey } from "./other-side.ts"
import type { OtherSide } from "./other-side.ts"

export class Other extends Context.Service<Other, OtherSide>()("test/Other") {}

export const key = testKey()
export const layerOther = Layer.effect(Other, Effect.gen(function*() {
  const { mstackHome, project, root } = yield* Computer
  const clock = yield* Clock.Clock
  const other = otherSide(join(root, "of the owner"), project, key, { now: () => clock.currentTimeMillisUnsafe() })
  const sending = yield* Effect.acquireRelease(Effect.promise(other.listen), () => Effect.promise(other.close))
  yield* (yield* Files).write(sendingPath(mstackHome, "facturas"), sending, 0o600)
  return other
}))

/** Runs a form for a caller that is no role, and gives what it printed with `--json`. */
export const runsAll = Effect.fnUntraced(function*(caller: Caller, program: AnyProgram, word: string, given: Readonly<Record<string, unknown>>) {
  const parts: Array<string> = []
  const requestId = Uuid.make(randomUUID())
  yield* execute(program, {
    word,
    given,
    call: { caller, requestId },
    format: "json",
    repeatable: false,
    trace: traceOf({ requestId, program: program.name, startedAt: performance.now() }, given),
    warn: () => Effect.void
  }, (text) => Effect.sync(() => void parts.push(text))) as Effect.Effect<unknown, { readonly _tag: string; readonly rule?: string; readonly says?: string }, any>
  return parts.join("").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as any)
})
export const runs = (...given: Parameters<typeof runsAll>) => Effect.map(runsAll(...given), ([first]) => first)

/** The records of a project that may release: a stage, and what is done when a credential leaks. */
export const readyRecords = { ...ownerSaid, "architecture/target.md": targetText({ rev: 1, from: "2026-12-20-target", stage: "1-launch" }), "architecture/stages/1-launch.md": stageText(1, { rev: 1, from: "2026-12-20-first-stage", state: "current" }) }

export const layerReleases = Layer.mergeAll(
  layerPost, layerPlatform({ home: "/home" }),
  layerTeam({ realRecords: true, world: { project: defaultProject, records: readyRecords } })
)

let count = 0
/** A change that the queue put in the base, with the title that its item has. */
export const enters = Effect.fnUntraced(function*(name: string, title: string, contents: Readonly<Record<string, string | null>>, more: Readonly<Record<string, unknown>> = {}) {
  const { base, commit, commitRecords } = yield* Computer
  const at = yield* now
  const merged = yield* commit(contents, `Merge ${name}`)
  count += 1
  const item = `WEB-${String(count).padStart(3, "0")}`
  const header = {
    format: "2.0", rev: 1, name, item, line: "web", kind: "fix", replaces: null, goal: title, left_out: "nothing", proof: "The case of the 31st",
    touches: Object.keys(contents), after: [], architecture: null, no_architecture: null, opened: { at, by: "general-cto", base }, outcome: "merged",
    merged: { at, commit: merged, reviewed_commit: merged, rounds: 1, batch: null }, ...more
  }
  yield* commitRecords({
    ...Object.fromEntries(Object.entries(itemFile({ id: item, line: "web" })).map(([path, text]) => [path, text.replace(/^# .*$/m, `# ${title}`)])),
    [`changes/${name}.md`]: `---\n${printYaml(header)}---\n# ${title}\n## Reports\n## Reviews\n`
  }, `Merge ${name}`)
  return merged
})

export const proposes = (environment = "production", more: Readonly<Record<string, unknown>> = {}) =>
  Effect.andThen(pass("1 minute"), one(infra, release, "propose", { environment, ...more }))
export const theCase = (decision: string) => Effect.map(Effect.flatMap(Records, (records) => records.get("decision", decision)), ({ value }) => `${value.before}${value.sections.map(({ text }) => text).join("")}`)
export const inChat: Caller = { _tag: "Controller", tool: "claude", chat: "chat-1" }
export const approves = (id: string, words = "Sí, que salga") => runs(inChat, release, "approve", { release: id, words })

/** The chat showed it, as `mstack inbox --shown` says. */
export const shows = Effect.fnUntraced(function*(decision: string) {
  const { value } = yield* (yield* Records).get("decision", decision)
  yield* (yield* Store).transaction((tx) => tx.put("shown", { item: itemOf("decision", decision), text_hash: decisionHash(value), at: tx.at }))
})

/** T11 writes this: what came back from the other side. */
export const comesBack = Effect.fnUntraced(function*(id: string, header: Partial<Release>) {
  const records = yield* Records
  const { value } = yield* records.get("release", id)
  yield* records.write({ records: [{ kind: "release", id: DatedId.make(id), rev: value.header.rev, value: { ...value, header: { ...value.header, ...header } } }], message: "It came back", by: infra })
  return yield* now
})
