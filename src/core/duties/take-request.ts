import { Effect } from "effect"
import { closedAsk, closedMessage } from "../product/messages.ts"
import { hasProduct } from "../product/now.ts"
import { closedFor, openSheetOf } from "../product/route.ts"
import { Address } from "../schema/address.ts"
import { DatedId } from "../schema/ids.ts"
import { duty } from "../services/duties.ts"
import { Records } from "../services/records.ts"
import { sinceSaid } from "./read/since.ts"

const generalCto = Address.make("general-cto")

/** What the general CTO reads that it has to do with it. */
const itsItems = "write the items that do it, and take it with `request take`"

export default duty({
  kind: "take-request",
  owes: Effect.gen(function*() {
    const records = yield* Records
    const confirmed = (yield* records.list("request")).filter(({ value: { header } }) => header.state === "confirmed")
    if (confirmed.length === 0) return []
    const asks = yield* records.list("product-ask")
    return yield* Effect.forEach(confirmed, ({ id, value: { header } }) => {
      const sheet = closedFor(id, asks)
      const open = openSheetOf(id, asks)
      return Effect.map(sinceSaid(["request.confirmed", "product.closed"], id), (since) => ({
        address: generalCto,
        subject: id,
        since,
        facts: { rev: header.rev, sheet: sheet === undefined ? null : DatedId.make(sheet.id) },
        // The role has the turn, or the owner does. With no ask, only the general CTO moves it
        ...(open === undefined ? {} : { waits_for: open.value.header.state === "asked" ? "reply" as const : "owner" as const })
      }))
    })
  }),
  says: ({ facts: { sheet }, subject }) =>
    sheet === null
      ? `the request ${subject}, that the owner confirmed: ${itsItems}`
      : `the items of the request ${subject}, whose sheet the owner closed in ${sheet}: write them, and take it with \`request take\``,
  message: Effect.fnUntraced(function*({ address, facts: { sheet }, subject }) {
    if (sheet !== null) return closedMessage(subject, yield* closedAsk(sheet))
    return {
      kind: "duty",
      from: "supervisor",
      to: address,
      subject,
      body: { text: `You owe the request ${subject}, that the owner confirmed: ${itsItems}.${(yield* hasProduct) ? " If it changes what the owner sees, ask for its sheet first with `product ask`." : ""}` }
    }
  })
})
