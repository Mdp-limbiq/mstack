import { Effect } from "effect"
import { Address, parseAddress } from "../schema/address.ts"
import { productLines } from "../schema/records/project.ts"
import { duty } from "../services/duties.ts"
import { isAskOver, productOf } from "../product/now.ts"
import { Records } from "../services/records.ts"
import { sinceSaid } from "./read/since.ts"

const generalCto = Address.make("general-cto")

/** What an item waited for of the product role, and is over: the owner closed it, it was dropped, or it was answered. */
const ofProduct = Effect.fnUntraced(function*(blockedBy: ReadonlySet<string | null>) {
  const asks = (yield* (yield* Records).list("product-ask")).filter((ask) => isAskOver(ask) && blockedBy.has(productOf(ask.id)))
  return yield* Effect.forEach(asks, ({ id, value: { header: { closed, for: its, rev } } }) =>
    Effect.map(closed === null ? sinceSaid([its === "question" ? "product.answered" : "product.closed"], id) : Effect.succeed(closed.at), (since) => ({
      address: generalCto,
      subject: productOf(id) as string,
      since,
      facts: { rev }
    })))
})

export default duty({
  kind: "apply-answer",
  owes: Effect.gen(function*() {
    const records = yield* Records
    const blocked = new Map(
      (yield* records.list("backlog")).flatMap(({ value: { header } }) => header.state === "blocked" ? [[header.id, header.blocked_by] as const] : [])
    )
    const over = yield* ofProduct(new Set(blocked.values()))
    const answered = (yield* records.list("decision")).filter(({ id, value: { header } }) =>
      header.state === "answered" && header.blocks.some((item) => blocked.get(item) === id))
    if (answered.length === 0) return over
    const project = (yield* records.get("project")).value.header
    /** Who asked may be a line that is no longer there. */
    const ctoOf = (asked: string) => {
      if (asked === "supervisor" || asked === "not recorded") return generalCto
      const parts = parseAddress(Address.make(asked))
      if (parts.role === "infrastructure-cto") return Address.make(asked)
      return parts.role === "line-cto" && productLines(project).includes(parts.line) ? Address.make(asked) : generalCto
    }
    const decided = yield* Effect.forEach(answered, ({ id, value: { header: { asked_by, rev } } }) =>
      Effect.map(sinceSaid(["decision.answered"], id), (since) => ({ address: ctoOf(asked_by), subject: id as string, since, facts: { rev } })))
    return [...decided, ...over]
  }),
  says: ({ subject }) =>
    subject.startsWith("product/")
      ? `what waited for ${subject}, that is over: each item that has it in \`blocked_by\` is \`open\` again, waits for something else or is dropped`
      : `what the owner decided in ${subject}: apply it to the items that it blocks, and open them again`
})
