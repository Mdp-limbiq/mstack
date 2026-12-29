import { Effect } from "effect"
import { fact, written } from "../guidance/known.ts"
import type { Known } from "../guidance/known.ts"
import { nowOf } from "../guidance/now.ts"
import { ownerSlots } from "../guidance/owner-slots.ts"
import type { Slots } from "../guidance/template.ts"
import { code, cut, entriesFor, inline } from "../guidance/words.ts"
import { milestoneTitle } from "../owner/titles.ts"
import { titleOf } from "../schema/body.ts"
import { Refused } from "../schema/errors.ts"
import type { DatedId } from "../schema/ids.ts"
import { asked } from "../schema/records/product-ask.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { isAskOver } from "./now.ts"
import type { Ask } from "./now.ts"

// The slots of the product role: what it was asked, the sheet as it is, and the owner's words.

const nobody = ({ address }: Known, says: string) =>
  new Refused({ rule: "no-such-address", says: `${says}, so nobody is at \`${address}\``, satisfy: "Ask it with `product ask`" })

/** When the role answered a sheet for the last time. Until then it read nothing of what the owner said. */
const lastSheet = Effect.gen(function*() {
  const sheets = (yield* (yield* Records).list("product-ask")).filter(({ value }) => value.header.for === "sheet").map(({ id }) => id)
  return (yield* (yield* Store).row("event", { kind: "product.answered", subject: { in: sheets } }, { order: ["-seq"] }))?.at ?? ""
})

/** What the owner confirmed and decided since then, the newest first. */
const unreadSince = Effect.fnUntraced(function*({ recordAt }: Known) {
  const records = yield* Records
  const last = yield* lastSheet
  const confirmed = new Map((yield* (yield* Store).rows("event", { kind: "request.confirmed" }, { order: ["seq"] })).map(({ at, subject }) => [subject, at as string]))
  const named = (one: KeptRecord<"request"> | KeptRecord<"decision">) => ({ id: one.id, name: `${one.kind}/${one.id}`, title: titleOf(one.value) ?? one.id })
  const requests = (yield* records.list("request")).filter(({ id, value: { header: { state } } }) =>
    state !== "draft" && state !== "withdrawn" && (confirmed.get(id) ?? "~") > last)
  const decisions = (yield* records.list("decision")).filter(({ value: { header: { answer } } }) => answer !== null && answer.at > last)
  const all = [...requests.map(named), ...decisions.map(named)].toSorted((a, b) => (a.id < b.id ? 1 : -1))
  return fact((most) =>
    all.length === 0
      ? "none"
      : `${inline(all.map(({ name, title }) => `${code(name)}, ${cut(title, Math.min(most, 20))}`), entriesFor(most))}. Each is in the folder of its kind in \`${recordAt("")}\``, "requests/, decisions/")
})

/** The whole exchange stays available to the next session, including after a rebuild. */
const repliesOf = ({ path, value: { header: { replies = [] } } }: Ask) =>
  replies.length === 0 ? undefined : fact(replies.map(({ words, understood }) =>
    understood === undefined ? words : `${words}\n(The controller understood: ${understood})`).join("\n\n"), path)

const trialSlots = Effect.fnUntraced(function*({ path, value: { header: { for: its, milestone } } }: Ask, { slots, yaml }: Known) {
  if (its !== "trial") return { "product.trial": undefined, "milestone.title": undefined, "serve.how": undefined } satisfies Slots
  const title = yield* milestoneTitle(milestone!)
  // `serve` is of a change, and here there is none: the role runs the command itself
  return {
    "product.trial": fact("yes", path),
    "milestone.title": fact((most) => cut(title, most), "milestones.yaml"),
    "serve.how": yaml.serve === undefined ? slots["project.start"] : fact(code(yaml.serve.command), "mstack.yaml")
  } satisfies Slots
})

export const productSlots = Effect.fnUntraced(function*(known: Known, id: DatedId) {
  const records = yield* Records
  const ask = yield* records.find("product-ask", id)
  if (ask === undefined) return yield* nobody(known, `nothing was asked of the product role as \`${id}\``)
  const { path, value } = ask
  if (isAskOver(ask)) return yield* nobody(known, `\`${id}\` is \`${value.header.state}\``)
  // Old asks can have the only copy of a reply in a separate document.
  const previous = value.header.for !== "sheet" ? [] : (yield* records.list("product-round"))
    .flatMap(({ path, value: { header } }) => "ask" in header && header.ask === id ? [path] : [])
  const sources = [...value.header.requests.map((id) => `requests/${id}.md`), ...previous]
  const what = written([under(value, asked), ...sources.map((file) => code(known.recordAt(file)))].join("\n"), path, { at: known.recordAt(path), isLast: true })
  const sheet = yield* records.find("product")
  const slots: Slots = {
    "project.name": known.slots["project.name"],
    "project.tools": known.slots["project.tools"],
    "project.instructions": yield* known.instructions,
    ...yield* ownerSlots(known),
    "project.goal": known.slots["project.goal"],
    "project.reality_test": known.slots["project.reality_test"],
    asked_by: fact(value.header.asked_by, path),
    "product.ask": { ...what, text: (most) => `a ${value.header.for}. ${typeof what.text === "string" ? what.text : what.text(most)}` },
    "product.path": fact(sheet === undefined ? "there is none yet" : `${known.recordAt(sheet.path)} (${sheet.value.header.state})`, "product.md"),
    "product.unread": yield* unreadSince(known),
    "product.reply": repliesOf(ask),
    ...yield* trialSlots(ask, known),
    now: yield* nowOf(known)
  }
  return { slots }
})
