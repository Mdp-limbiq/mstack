import { Effect } from "effect"
import { asWritten, nowTime, refuse, refuseKeys } from "../owner/check-text.ts"
import { alreadySo, carryOut, toDo } from "../owner/intents.ts"
import type { Call } from "../program/contract.ts"
import { wakesProduct } from "./messages.ts"
import { askRecord, askWith } from "./now.ts"
import { findTalk, holdOwner, talkOver } from "./talk.ts"
import type { OwnerSaid } from "./talk.ts"

export interface Replied extends OwnerSaid {
  readonly understood?: string | undefined
}

/** Preserve the original words separately from the chat's reading of them. */
export const replyProduct = Effect.fnUntraced(function*<A, E, R>(given: Replied, call: Call, answer: Effect.Effect<A, E, R>) {
  const by = yield* holdOwner(call)
  const { id } = given
  const words = asWritten(given.words)
  const understood = given.understood?.trim()
  yield* refuseKeys(understood ?? "")
  const judge = Effect.gen(function*() {
    const ask = yield* findTalk({ ...given, words })
    const { for: what, rev, state } = ask.value.header
    if (what !== "sheet") {
      return yield* refuse("no-such-ask", `\`${id}\` is a trial, and not a sheet`, "What the owner misses there is a request: `mstack request draft`")
    }
    if (state === "closed" || state === "dropped") return yield* talkOver(ask)
    const replies = ask.value.header.replies ?? []
    const last = replies.at(-1)
    if (state === "asked" && last?.rev === rev && last.words === words && last.by === by) return alreadySo
    const reply = { by, at: yield* nowTime, words, rev: rev + 1, ...(understood ? { understood } : {}) }
    const next = askWith(ask, { state: "asked", replies: [...replies, reply] })
    return toDo({
      by,
      says: `Reply to ${id}`,
      records: [askRecord(next)],
      message: wakesProduct(next),
      closes: id
    })
  })
  return yield* carryOut(call, { kind: "product", subject: id }, judge, answer)
})
