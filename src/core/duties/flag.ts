import { Effect } from "effect"
import { ctoOfFlag } from "../guidance/index.ts"
import type { Uuid } from "../schema/ids.ts"
import { printMessageBody } from "../schema/message-text.ts"
import { Unavailable } from "../schema/errors.ts"
import { duty } from "../services/duties.ts"
import { Store } from "../services/store.ts"
import { inOneMessage } from "./state/in-one-message.ts"

export default duty({
  kind: "flag",
  owes: Effect.gen(function*() {
    const open = yield* (yield* Store).rows("flag", { state: "open" }, { order: ["at", "id"] })
    return yield* Effect.forEach(open, ({ at, id, subject }) =>
      Effect.map(ctoOfFlag(subject), (address) => ({ address, subject, since: at, facts: { flag: id } })))
  }),
  says: ({ facts: { flag }, subject }) => `an answer to the flag ${flag}, about ${subject}: look whether what it says is so, do what it needs, and close it with \`flag_settle\``,
  message: Effect.fnUntraced(function*({ address, facts: { flag }, subject }) {
    const store = yield* Store
    const row = yield* store.row("flag", { id: flag as Uuid })
    if (row === undefined) return yield* new Unavailable({ needs: `the flag ${flag}`, says: "the store does not have it" })
    const text = yield* store.readText({ path: row.text_path, sha256: row.text_sha256 })
    const lengthOf = (its: string) => {
      const printed = printMessageBody("flag", { flag, text: its })
      return printed._tag === "Success" ? printed.success.length : its.length
    }
    return { kind: "flag", from: "supervisor", to: address, subject, body: { flag, text: yield* inOneMessage(store, text, lengthOf) } }
  })
})
