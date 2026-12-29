import { Effect } from "effect"
import { architectureNow } from "../architectures/now.ts"
import type { ArchitectureNow } from "../architectures/now.ts"
import { deciderOf } from "../infrastructure/route.ts"
import type { Reader } from "../schema/address.ts"
import { titleOf } from "../schema/body.ts"
import { Refused } from "../schema/errors.ts"
import type { DatedId } from "../schema/ids.ts"
import { under } from "../schema/records/record.ts"
import { sheetSlot } from "../product/user.ts"
import { Records } from "../services/records.ts"
import { Workspaces } from "../services/workspaces.ts"
import { fact, written } from "./known.ts"
import type { Known } from "./known.ts"
import { nowOf } from "./now.ts"
import { ownerSlots } from "./owner-slots.ts"
import type { Slots } from "./template.ts"
import { code, cut, entriesFor, inline, listed } from "./words.ts"

const nobody = ({ address }: Known, says: string) =>
  new Refused({ rule: "no-such-address", says: `${says}, so nobody is at \`${address}\``, satisfy: "`record list architecture` has the ones that there are, with their state" })

const theArchitecture = (known: Known, id: DatedId) =>
  architectureNow(id).pipe(Effect.catchTag("Refused", (refused) => Effect.fail(refused.rule === "no-such-architecture" ? nobody(known, refused.says) : refused)))

/** What the two prompts have in common. */
const slotsOfArchitecture = ({ id, record: { path, value } }: ArchitectureNow, { recordAt, slots }: Known) => {
  const { header: { left_out, must_hold } } = value
  const at = recordAt(path)
  return {
    "project.name": slots["project.name"],
    "architecture.slug": fact(id, path),
    "architecture.problem": written(under(value, "Problem"), path, { at, isLast: true }),
    "architecture.must_hold": must_hold.length === 0 ? undefined : written(must_hold.map((one) => one.trim().replace(/[.;]$/, "")).join("; "), path, { at, isLast: true }),
    "architecture.left_out": written(left_out, path, { at, isLast: true })
  } satisfies Slots
}

const itemsThatWait = Effect.fnUntraced(function*({ record: { value: { header: { items } } } }: ArchitectureNow) {
  if (items.length === 0) return undefined
  const known = new Map((yield* (yield* Records).list("backlog")).map(({ id, value }) => [id, titleOf(value)]))
  return fact((most) =>
    inline(items.map((id) => known.get(id) === undefined ? id : `${id} (${cut(known.get(id)!, Math.min(most, 15))})`), entriesFor(most)), "backlog/")
})

/** What the owner answered about its items, and the architectures that were decided. The newest first. */
const decidedBefore = Effect.fnUntraced(function*({ id, record: { value: { header: { items } } } }: ArchitectureNow, { recordAt }: Known) {
  const records = yield* Records
  const answers = (yield* records.list("decision")).flatMap(({ id: one, value }) => {
    const { answer, blocks, state } = value.header
    return state !== "answered" || answer === null || !blocks.some((item) => items.includes(item)) ? [] : [{ name: `decision/${one}`, title: `${titleOf(value) ?? one} ${answer.key}` }]
  })
  const architectures = (yield* records.list("architecture")).flatMap(({ id: one, value }) =>
    value.header.state !== "decided" || one === id ? [] : [{ name: `architecture/${one}`, title: titleOf(value) ?? one }])
  const all = [...answers.toReversed(), ...architectures.toReversed()]
  if (all.length === 0) return undefined
  return fact((most) =>
    `${inline(all.map(({ name, title }) => `${code(name)}, ${cut(title, Math.min(most, 20))}`), entriesFor(most))}. Each is in the folder of its kind in \`${recordAt("")}\``, "decisions/, architecture/adr/")
})

/** The goal of the target, and the stage of today with what will say that it ends. */
export const whereItStands = Effect.fnUntraced(function*({ recordAt }: Known) {
  const records = yield* Records
  const none = (source: string) => fact("there is none yet", source)
  const target = yield* records.find("architecture-target")
  if (target === undefined) return { "target.line": none("architecture/target.md"), "stage.line": none("architecture/target.md") }
  const { goal, stage: id } = target.value.header
  const stage = id === null ? undefined : yield* records.find("architecture-stage", id)
  const amount = (value: number | null, unit: string) => (value === null ? "no amount" : `${value} ${unit}`.trim())
  return {
    "target.line": fact((most) => `«${cut(goal, Math.min(most, 30)).replace(/[.;]$/, "")}», in \`${recordAt(target.path)}\``, target.path),
    "stage.line": stage === undefined ? none(target.path) : fact((most) => {
      const { triggers } = stage.value.header
      const its = triggers.map(({ full, measure, near, unit, when }) => `${cut(measure, Math.min(most, 15))}, ${when} ${amount(near, unit)}, and it runs out at ${amount(full, unit)}`)
      return `${code(id!)}, in \`${recordAt(stage.path)}\`${its.length === 0 ? "" : `. It is about to end when: ${listed(its, entriesFor(most)).join("; ")}`}`
    }, stage.path)
  } satisfies Slots
})

/** What runs today is written down, at least one part of it. */
const hasSystem = Effect.gen(function*() {
  const system = yield* (yield* Records).find("system")
  return system !== undefined && system.value.sections.some(({ text }) => text.trim() !== "")
})

export const architectSlots = Effect.fnUntraced(function*(known: Known, id: DatedId) {
  const now = yield* theArchitecture(known, id)
  const { path, value: { header } } = now.record
  if (header.state === "decided" || header.state === "superseded") return yield* nobody(known, `the architecture \`${id}\` is \`${header.state}\``)
  const slots: Slots = {
    ...slotsOfArchitecture(now, known),
    "project.instructions": yield* known.instructions,
    ...yield* ownerSlots(known),
    "architecture.asked_by": fact(header.asked_by, path),
    "architecture.decided_by": fact(code(deciderOf(header)), path),
    "architecture.target": header.kind === "target" ? fact("yes", path) : undefined,
    "architecture.stage": header.kind === "stage" && header.stage !== null ? fact(header.stage, path) : undefined,
    "architecture.change": header.kind === "change" ? fact("yes", path) : undefined,
    "architecture.exists": (yield* hasSystem) ? fact("yes", "system.md") : undefined,
    ...(yield* whereItStands(known)),
    "architecture.items": yield* itemsThatWait(now),
    "architecture.decisions": yield* decidedBefore(now, known),
    // The line about the sheet is there once the owner closed it
    "product.sheet": yield* sheetSlot(known),
    now: yield* nowOf(known, { own: `${id} is ${header.state}.` })
  }
  return { slots }
})

/** Never put the full record, earlier findings or options in the point reader's brief. */
export const architectureReviewerSlots = Effect.fnUntraced(function*(known: Known, id: DatedId, reader: Reader) {
  const now = yield* theArchitecture(known, id)
  const { path, value: { header } } = now.record
  if (header.state !== "proposed" || reader.mode === "judge") return yield* nobody(known, `${id} is \`${header.state}\` and waits for no reader`)
  const point = reader.mode === "point" ? yield* (yield* Records).find("architecture-point", reader.point) : undefined
  if (reader.mode === "point" && (!header.points.includes(reader.point) || point?.value.header.from !== id)) {
    return yield* nobody(known, `${id} has no point \`${reader.point}\``)
  }
  const slots: Slots = {
    "project.name": known.slots["project.name"],
    "project.tools": known.slots["project.tools"],
    "project.instructions": yield* known.instructions,
    "architecture.slug": fact(id, path),
    "mode.fresh": reader.mode === "fresh" ? fact("yes", path) : undefined,
    "mode.whole": reader.mode === "whole" ? fact("yes", path) : undefined,
    "mode.point": point === undefined ? undefined : fact("yes", point.path),
    "workspace.base": fact((yield* Workspaces).folderOf(known.address), path),
    "architecture.problem": undefined,
    "architecture.must_hold": undefined,
    "architecture.left_out": undefined,
    "architecture.path": undefined,
    "architecture.points": undefined,
    "decision.text": undefined,
    ...(point === undefined ? {
      ...slotsOfArchitecture(now, known),
      "architecture.path": fact(known.recordAt(path), path),
      "architecture.points": header.points.length === 0 ? undefined : fact(known.recordAt("architecture/points"), path)
    } : {
      "decision.text": fact(`### ${point.id}\n\n${under(point.value, "The point")}\n\n**Decision**\n${under(point.value, "Decision")}`, point.path)
    })
  }
  return { slots }
})
