import { Effect } from "effect"
import { refuse, refuseKeys } from "../owner/check-text.ts"
import { refuseIfNotYours } from "../owner/yours.ts"
import { nameOf } from "../program/caller.ts"
import type { Call } from "../program/contract.ts"
import type { DatedId } from "../schema/ids.ts"
import { Records } from "../services/records.ts"
import { hasProduct, noProduct } from "./now.ts"
import type { Ask } from "./now.ts"

// What `product reply` and `product close` ask of whoever calls.

export interface OwnerSaid {
  readonly id: DatedId
  readonly words: string
}

export const holdOwner = Effect.fnUntraced(function*({ caller }: Call) {
  if (!(yield* hasProduct)) return yield* noProduct("What the owner wants is a request: `mstack request draft`")
  const who = nameOf(caller)
  if (who !== "owner" && who !== "controller") {
    return yield* refuse(
      "not-registered",
      "Only the chat that is registered for the project sends what the owner says of the sheet",
      "Say it in that chat, or register this one with `mstack controller here --tool claude|codex`"
    )
  }
  yield* refuseIfNotYours(caller)
  return who
})

/** The sheet or the trial, and the words. A question is of who asked it. */
export const findTalk = Effect.fnUntraced(function*({ id, words }: OwnerSaid) {
  const ask = yield* (yield* Records).find("product-ask", id)
  if (ask === undefined || ask.value.header.for === "question") {
    return yield* refuse(
      "no-such-ask",
      ask === undefined ? `Nothing was asked of the product role as \`${id}\`` : `\`${id}\` is a question of the team, and not a sheet`,
      "Give the id that `mstack inbox` prints with the sheet"
    )
  }
  if (words.trim() === "") return yield* refuse("empty-words", "There are no words of the owner", "Give on standard input exactly what the owner wrote")
  yield* refuseKeys(words)
  return ask
})

/** Nobody can say anything of it any more. */
export const talkOver = ({ id, value: { header: { closed, state } } }: Ask) =>
  refuse(
    "sheet-closed",
    `\`${id}\` is \`${state}\`${closed === null ? "" : `: the owner said «${closed.words}»`}`,
    "What the owner wants now is a request: `mstack request draft`. The next sheet starts from this one"
  )
