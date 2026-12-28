import { Clock, Effect } from "effect"
import { productOf } from "../product/now.ts"
import type { Ask } from "../product/now.ts"
import { factsOf, wakesProduct } from "../product/messages.ts"
import { Time } from "../schema/ids.ts"
import { duty } from "../services/duties.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"

/**
 * Since the wake of this revision was written. A reply writes the record first and its message after it: in between
 * nothing has said this revision, and the wake of the one before, that was heard and done, is not taken for it.
 */
const sinceOf = Effect.fnUntraced(function*(ask: Ask) {
  const { id } = wakesProduct(ask)
  const wakes = yield* (yield* Store).rows("event", { kind: { in: ["product.asked", "product.replied"] }, subject: ask.id })
  const said = wakes.find(({ data }) => (data as { readonly message?: string }).message === id)
  return said?.at ?? Time.make(new Date(yield* Clock.currentTimeMillis).toISOString())
})

export default duty({
  kind: "product",
  owes: Effect.gen(function*() {
    const records = yield* Records
    const asks = (yield* records.list("product-ask")).filter(({ value }) => value.header.state === "asked")
    if (asks.length === 0) return []
    // It goes on with the answers of its researchers, that wake it
    const asking = new Set((yield* records.list("research")).flatMap(({ value: { header } }) => header.state === "asked" ? [header.asked_by] : []))
    return yield* Effect.forEach(asks, (ask) =>
      Effect.map(sinceOf(ask), (since) => ({
        address: productOf(ask.id),
        subject: ask.id,
        since,
        facts: factsOf(ask),
        ...(asking.has(productOf(ask.id)) ? { waits_for: "reply" as const } : {})
      })))
  }),
  says: ({ facts, subject }) => `${facts.for === "question" ? "the answer to" : `the ${facts.for} of`} \`${subject}\`: give it with \`product_answer\``,
  message: Effect.fnUntraced(function*({ subject }) {
    return wakesProduct(yield* (yield* Records).get("product-ask", subject))
  })
})
