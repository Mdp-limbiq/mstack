import { Effect } from "effect"
import { nowTime, refuse } from "../owner/check-text.ts"
import { alreadySo, carryOut, toDo } from "../owner/intents.ts"
import type { Call } from "../program/contract.ts"
import { DatedId } from "../schema/ids.ts"
import type { Commit } from "../schema/ids.ts"
import type { Address } from "../schema/address.ts"
import { answered, asked } from "../schema/records/product-ask.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, NewRecord } from "../services/records.ts"
import { Tree } from "../services/tree.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import type { AskedNow, ProductAsked } from "./ask.ts"
import { wakesProduct } from "./messages.ts"
import { askRecord, askWith, inSection } from "./now.ts"
import type { Ask } from "./now.ts"
import { openSheet } from "./route.ts"

// `product ask` with `for: sheet`: one draft at a time for the whole project. What comes while it is open joins it.

/** What the owner confirmed, that says who asks for the sheet. */
const requestOf = Effect.fnUntraced(function*(id: DatedId) {
  const found = yield* (yield* Records).find("request", id)
  if (found === undefined) return yield* refuse("no-such-request", `There is no request \`${id}\``, "Look at them with `record list request`")
  const { state } = found.value.header
  if (state !== "confirmed" && state !== "taken") {
    return yield* refuse("not-confirmed", `The request \`${id}\` is \`${state}\``, "Only one that the owner confirmed goes to the product role")
  }
})

const newSheetAsk = (id: DatedId, what: string, asked_by: Address, commit: Commit, request: DatedId): Ask => ({
  kind: "product-ask",
  id,
  path: `product/asks/${id}.md`,
  text: "",
  value: {
    header: { format: "2.0", rev: 1, for: "sheet", state: "asked", asked_by, commit, requests: [request], milestone: null, closed: null },
    before: "",
    sections: [{ heading: asked, text: inSection(what) }, { heading: answered, text: "\n" }]
  }
})

/** The role knows only what was asked, so what is asked of the second request goes there too. */
const joined = (open: Ask, request: DatedId, what: string): Ask => {
  const more = askWith(open, { state: "asked", requests: [...open.value.header.requests, request] })
  const text = `${under(open.value, asked)}\n\nOf \`${request}\`, that came later:\n\n${inSection(what).trim()}`
  return { ...more, value: { ...more.value, sections: more.value.sections.map((one) => one.heading.trim() === asked ? { ...one, text: `\n${text}\n` } : one) } }
}

/** The sheet that the owner closed is a draft again. Its text does not change until the role answers. */
const draftAgain = (sheet: KeptRecord<"product"> | undefined): ReadonlyArray<NewRecord> =>
  sheet?.value.header.state !== "closed"
    ? []
    : [{ kind: "product", id: "", rev: sheet.value.header.rev, value: { ...sheet.value, header: { ...sheet.value.header, state: "draft" } } }]

export const askSheet = Effect.fnUntraced(function*({ request, slug, what }: ProductAsked & { readonly request: DatedId }, { address }: RoleCaller, call: Call) {
  const records = yield* Records
  const base = yield* (yield* Tree).base
  const name = `${(yield* nowTime).slice(0, 10)}-${slug}`
  let id = DatedId.make(name)

  const judge = Effect.gen(function*() {
    // Whether there is a sheet open is looked at and not written
    const commit = yield* records.commit
    yield* requestOf(request)
    const asks = yield* records.list("product-ask")
    const open = openSheet(asks)
    if (open?.value.header.requests.includes(request) === true) {
      id = DatedId.make(open.id)
      return alreadySo
    }
    const read = { commit, kinds: ["product-ask", "request"] as const }
    if (open !== undefined) {
      id = DatedId.make(open.id)
      const ask = joined(open, request, what)
      return toDo({
        by: address,
        says: `Put ${request} in ${id}`,
        records: [askRecord(ask)],
        message: wakesProduct(ask),
        read
      })
    }
    id = DatedId.make(name)
    for (let count = 2; asks.some((one) => one.id === id); count += 1) id = DatedId.make(`${name}-${count}`)
    const ask = newSheetAsk(id, what, address, base, request)
    return toDo({
      by: address,
      says: `Ask the product role for the sheet: ${id}`,
      records: [askRecord(ask), ...draftAgain(yield* records.find("product"))],
      message: wakesProduct(ask),
      read
    })
  })
  const answer = Effect.gen(function*() {
    const { value } = yield* records.get("product-ask", id)
    return { id, for: "sheet", state: value.header.state } satisfies AskedNow as AskedNow
  })
  // One that joins is of the ask that is there, so whoever speaks next of it finishes what this left halfway
  const there = openSheet(yield* records.list("product-ask"))
  return yield* carryOut(call, { kind: "product", subject: there?.id ?? name }, judge, answer)
})
