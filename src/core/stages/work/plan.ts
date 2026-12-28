import { DateTime, Effect, Schema } from "effect"
import type { InputOf } from "../../program/fields.ts"
import type { open } from "../../program/contracts/open.ts"
import { parseAddress } from "../../schema/address.ts"
import type { Address } from "../../schema/address.ts"
import { Misused } from "../../schema/errors.ts"
import { ChangeName, DatedId, Time } from "../../schema/ids.ts"
import type { Line } from "../../schema/ids.ts"
import type { BacklogItem, Touches } from "../../schema/records/backlog.ts"
import type { Change } from "../../schema/records/change.ts"
import { dangerOf } from "../../schema/records/mstack-yaml.ts"
import { firstLine, infrastructureLine } from "../../schema/records/project.ts"
import type { MstackYaml } from "../../schema/records/mstack-yaml.ts"
import { Records } from "../../services/records.ts"
import { Tree } from "../../services/tree.ts"
import { plainPath, thatMeet } from "../facts/paths.ts"
import { noSuchChange } from "../facts/read.ts"
import { holdLine } from "./caller.ts"
import { isUsed } from "./names.ts"
import { refuse } from "./refuse.ts"

// From what was asked to the header of the new change, or the refusal. Nothing is written here.

export type Given = InputOf<(typeof open)["forms"]["only"]["input"]>
/** Null: the supervisor. */
export type By = Address | null

export const nowAsTime = Effect.map(DateTime.now, (now) => Time.make(DateTime.formatIso(now)))

const isEmpty = (text: string | undefined) => text === undefined || text.trim() === ""

/** From the root of the project, so that two that name one file say the same. */
const cleanTouches = (touches: Touches) => {
  if (touches === "unknown") return Effect.succeed(touches)
  const wrong = touches.find((path) => path.trim().startsWith("/") || path.split("/").includes("..") || path.trim() === "")
  return wrong === undefined
    ? Effect.succeed([...new Set(touches.map(plainPath))])
    : Effect.fail(new Misused({ says: `\`${wrong}\` is not a path from the root of the project` }))
}

const changeNames = Effect.fnUntraced(function*(after: ReadonlyArray<string>) {
  const records = yield* Records
  return yield* Effect.forEach(after, (name) =>
    Effect.gen(function*() {
      if (!Schema.is(ChangeName)(name)) return yield* new Misused({ says: `\`${name}\` is not the name of a change` })
      return (yield* records.find("change", name)) === undefined ? yield* noSuchChange(name) : name
    }))
})

const itemOf = Effect.fnUntraced(function*(given: Given, by: By) {
  if (given.item === undefined) return undefined
  const item = (yield* (yield* Records).find("backlog", given.item))?.value.header
  if (item === undefined) return yield* refuse("no-such-item", `there is no item ${given.item}`, "`mstack record list backlog` has them")
  if ((given.kind ?? item.kind) === "document") return yield* new Misused({ says: "the kind `document` has no item: its goal names the pages" })
  if (by !== null) yield* holdLine(by, item.line, item.id)
  if (item.state === "open") return item
  const why = item.state === "blocked" ? `it is blocked by ${item.blocked_by}` : `it is \`${item.state}\``
  const satisfy = item.state === "proposed" ? "Write it as `open`, with the request that it serves" : "Only an item that is `open` becomes a change"
  return yield* refuse("item-not-ready", `${item.id}: ${why}`, satisfy)
})

type Asked = Pick<Change, "goal" | "left_out" | "proof">
/** What a change says of itself, with nothing where there is nothing. */
export const askedOf = ({ goal, left_out, proof }: { readonly [K in keyof Asked]: Asked[K] | undefined } & { readonly goal: string }): Asked => ({
  goal,
  ...(left_out === undefined || isEmpty(left_out) ? {} : { left_out }),
  ...(proof === undefined || isEmpty(proof) ? {} : { proof })
})

/** What the item already has is not written twice. */
const fieldsOf = Effect.fnUntraced(function*(given: Given, item: BacklogItem | undefined) {
  const goal = given.goal ?? item?.goal
  const empty = isEmpty(goal) ? ["`goal`"] : []
  if (given.no_architecture === true && isEmpty(given.why_no_architecture)) empty.push("`why_no_architecture`")
  if (empty.length > 0) return yield* refuse("empty-field", `${empty.join(", ")} is empty`, "Write it. The writer and the reviewer read it before the code")
  return askedOf({ ...item, ...given, goal: goal! })
})

/** The architecture that was decided for the item, and why there is none when what it touches asks for one. */
const architectureOf = Effect.fnUntraced(function*(given: Given, { item, touches, yaml }: { readonly item: BacklogItem | undefined; readonly touches: Touches; readonly yaml: MstackYaml }) {
  const architectures = item === undefined ? [] : yield* (yield* Records).list("architecture")
  const decided = architectures.filter(({ value: { header } }) => header.state === "decided" && header.items.includes(item!.id)).at(-1)
  const no_architecture = given.no_architecture === true ? given.why_no_architecture! : null
  const danger = touches === "unknown" ? [] : thatMeet(touches, dangerOf(yaml))
  if (danger.length > 0 && decided === undefined && no_architecture === null) {
    return yield* refuse(
      "architecture-due",
      `${danger.join(", ")} is where an error costs money, access or data, and no architecture of ${item?.id ?? "it"} is decided`,
      "Ask for one with `mstack architecture ask`, or give `--no-architecture` with its reason, that the reviewer reads"
    )
  }
  return { architecture: decided === undefined ? null : DatedId.make(decided.id), no_architecture }
})

const lineOf = Effect.fnUntraced(function*(by: By, item: BacklogItem | undefined): Effect.fn.Return<Line, Effect.Error<ReturnType<typeof holdLine>>, Records> {
  if (item !== undefined) return item.line
  const parts = by === null ? undefined : parseAddress(by)
  if (parts?.role === "line-cto") return parts.line
  if (parts?.role === "infrastructure-cto") return infrastructureLine
  return firstLine((yield* (yield* Records).get("project")).value.header)
})

/** Who writes it, when it is who opens it. */
const itselfOf = Effect.fnUntraced(function*(given: Given, by: By) {
  const role = by === null ? undefined : parseAddress(by).role
  if (role === "documenter") {
    return given.kind === "document" ? by : yield* refuse("only-documents", `the documenter does not open a \`${given.kind}\``, "Tell a CTO what is wrong in the code")
  }
  if (given.self !== true) return null
  return by ?? (yield* new Misused({ says: "the supervisor writes no change" }))
})

export const nameIsFree = Effect.fnUntraced(function*(name: ChangeName) {
  if (yield* isUsed(name)) return yield* refuse("name-used", `there was a change \`${name}\``, "Give it a name that no change had. It is in commits, refs and messages")
})

/** The header of a new change of an item, or of some pages. */
export const planNew = Effect.fnUntraced(function*(given: Given, by: By) {
  yield* nameIsFree(given.name)
  const { name } = given
  const records = yield* Records
  const item = yield* itemOf(given, by)
  const kind = given.kind ?? (item === undefined ? "document" : item.kind ?? "feature")
  const itself = yield* itselfOf({ ...given, kind }, by)
  const fields = yield* fieldsOf(given, item)
  const touches = yield* cleanTouches(given.touches ?? item?.touches ?? "unknown")
  const architecture = yield* architectureOf(given, { item, touches, yaml: yield* records.mstackYaml() })
  const after = yield* changeNames(given.after ?? [])
  const header: Change = {
    format: "2.0",
    rev: 1,
    name,
    item: item?.id ?? null,
    line: yield* lineOf(by, item),
    kind,
    ...(itself === null ? {} : { writer: itself }),
    replaces: given.replaces ?? null,
    ...fields,
    touches,
    after,
    ...architecture,
    opened: { at: yield* nowAsTime, by: by ?? "supervisor", base: yield* (yield* Tree).base },
    outcome: "open"
  }
  const early = item === undefined ? [] : yield* Effect.filter(item.after, (id) =>
    Effect.map(records.find("backlog", id), (one) => one?.value.header.state !== "done"))
  return { header, lines: early.length === 0 ? [] : [`${item!.id} comes after ${early.join(", ")}, that is not done`] }
})

/** The header of the change that takes a merged one out. It is a change like any other: it is checked, and somebody reads it. */
export const planUndo = Effect.fnUntraced(function*(given: Given, undone: ChangeName, by: By) {
  yield* nameIsFree(given.name)
  const record = yield* (yield* Records).find("change", undone)
  if (record === undefined) return yield* noSuchChange(undone)
  const { header } = record.value
  if (by !== null) yield* holdLine(by, header.line, undone)
  if (header.outcome !== "merged" || header.merged == null) {
    return yield* refuse("not-merged", `${undone} is \`${header.outcome}\``, "Only what is in the base is undone. An open change is abandoned")
  }
  const { commit } = header.merged
  const asked: Given = { ...given, kind: given.kind ?? header.kind }
  const itself = yield* itselfOf(asked, by)
  const { merged: _, origin: __, ...rest } = header
  const undoing: Change = {
    ...rest,
    rev: 1,
    name: given.name,
    kind: asked.kind!,
    replaces: null,
    goal: given.goal ?? `What \`${undone}\` brought is out of the base: \`git revert -m 1 ${commit}\`.`,
    left_out: given.left_out ?? "Anything that came after it, and any other repair.",
    proof: given.proof ?? `The checks pass, and what \`${undone}\` changed is as it was before ${commit}.`,
    touches: yield* cleanTouches(given.touches ?? header.touches),
    after: yield* changeNames(given.after ?? []),
    architecture: null,
    no_architecture: given.why_no_architecture ?? `It takes out \`${undone}\` and brings nothing new.`,
    opened: { at: yield* nowAsTime, by: by ?? "supervisor", base: yield* (yield* Tree).base },
    outcome: "open"
  }
  const { writer: ___, ...ofAWriter } = undoing
  return { header: itself === null ? ofAWriter : { ...ofAWriter, writer: itself }, lines: [`It undoes ${undone}, that entered with ${commit}`] }
})
