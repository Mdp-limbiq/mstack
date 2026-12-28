import { DateTime, Effect } from "effect"
import { carryOut, alreadySo, toDo } from "../owner/intents.ts"
import type { Call } from "../program/contract.ts"
import type { product } from "../program/contracts/product.ts"
import type { InputOf } from "../program/fields.ts"
import type { Address } from "../schema/address.ts"
import { DatedId } from "../schema/ids.ts"
import type { Commit } from "../schema/ids.ts"
import { answered, asked } from "../schema/records/product-ask.ts"
import type { ProductAskState, ProductFor } from "../schema/records/product-ask.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import type { ValueOf } from "../services/records.ts"
import { Tree } from "../services/tree.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdNoKey, refuse } from "../stages/work/refuse.ts"
import { askSheet } from "./ask-sheet.ts"
import { wakesProduct } from "./messages.ts"
import { hasProduct, inSection, notForThisProject } from "./now.ts"
import type { Ask } from "./now.ts"

export type ProductAsked = InputOf<(typeof product)["forms"]["ask"]["input"]>

export interface AskedNow {
  readonly id: DatedId
  readonly for: ProductFor
  readonly state: ProductAskState
}

const hold = Effect.fnUntraced(function*(given: ProductAsked, by: Address) {
  if (!(yield* hasProduct)) return yield* notForThisProject
  if (given.for !== "question" && by !== "general-cto") {
    return yield* refuse("only-general-cto", `${by} asks for a ${given.for}`, "Ask a `question`, or tell the general CTO with `send` why it is needed")
  }
  if (given.what.trim() === "") return yield* refuse("empty-field", "`what` is empty", "Say what you ask, and what to look at: the product role knows only this and the records")
  yield* holdNoKey(given.what)
})

const newQuestion = ({ for: its, milestone, what }: ProductAsked, asked_by: Address, commit: Commit): ValueOf<"product-ask"> => ({
  header: { format: "2.0", rev: 1, for: its, state: "asked", asked_by, commit, requests: [], milestone: milestone ?? null, closed: null },
  before: "",
  sections: [{ heading: asked, text: inSection(what) }, { heading: answered, text: "\n" }]
})

/**
 * As many as are needed at once, each with its session. The same question of the same address, asked again while nobody
 * answered it, or answered with the base where it is now, is the one that is there. A trial is asked as a question is.
 */
const askQuestion = Effect.fnUntraced(function*(given: ProductAsked, { address }: RoleCaller, call: Call) {
  const { slug, what } = given
  const records = yield* Records
  const commit = yield* (yield* Tree).base
  const name = `${DateTime.formatIso(yield* DateTime.now).slice(0, 10)}-${slug}`
  const isCalled = new RegExp(`^\\d{4}-\\d\\d-\\d\\d-${slug}(-\\d+)?$`)
  const isTheSame = ({ id, value }: Ask) => {
    const { asked_by, commit: at, for: its, milestone, state } = value.header
    return isCalled.test(id) && its === given.for && milestone === (given.milestone ?? null) && asked_by === address && under(value, asked) === inSection(what).trim() &&
      (state === "asked" || (state === "answered" && at === commit))
  }

  let id = DatedId.make(name)
  const judge = Effect.gen(function*() {
    const all = yield* records.list("product-ask")
    const same = all.findLast(isTheSame)
    if (same !== undefined) {
      id = same.id as DatedId
      return alreadySo
    }
    id = DatedId.make(name)
    for (let count = 2; all.some((one) => one.id === id); count += 1) id = DatedId.make(`${name}-${count}`)
    const value = newQuestion(given, address, commit)
    const ask: Ask = { kind: "product-ask", id, path: `product/asks/${id}.md`, text: "", value }
    return toDo({
      by: address,
      says: `Ask the product role ${id}`,
      records: [{ kind: "product-ask", id, rev: 0, value }],
      message: wakesProduct(ask)
    })
  })
  // The intent has the name with no number, because the number is known only when it is written
  return yield* carryOut(call, { kind: "product", subject: name }, judge, Effect.suspend(() =>
    Effect.map(records.get("product-ask", id), ({ value }): AskedNow => ({ id, for: given.for, state: value.header.state }))))
})

export const askProduct = Effect.fnUntraced(function*(given: ProductAsked, by: RoleCaller, call: Call) {
  yield* hold(given, by.address)
  // The contract holds that a sheet has its request
  return given.for === "sheet" ? yield* askSheet({ ...given, request: given.request! }, by, call) : yield* askQuestion(given, by, call)
})
