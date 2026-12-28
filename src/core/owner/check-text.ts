import { Clock, Effect } from "effect"
import { Refused } from "../schema/errors.ts"
import { Time } from "../schema/ids.ts"
import { longestBody } from "../schema/messages.ts"
import { refuseSecrets } from "../schema/secrets.ts"
import type { KeptRecord } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { decisionHash, itemOf } from "./marks.ts"

export const refuse = (rule: string, says: string, satisfy: string) => new Refused({ rule, says, satisfy })

/** An answer is for the question and options the owner saw, even when the id has not changed. */
export const requireShown = Effect.fnUntraced(function*({ id, value }: KeptRecord<"decision">) {
  const seen = yield* (yield* Store).row("shown", { item: itemOf("decision", id), text_hash: decisionHash(value) })
  if (value.header.state !== "asked" || seen === undefined) {
    return yield* refuse(
      "never-shown",
      `The owner did not see \`${id}\` as it is now`,
      "Show it whole, as `mstack inbox` prints it, and mark it with `mstack inbox --shown <mark>`. Then the owner answers"
    )
  }
})

/** Before anything is kept: an intent has the whole text, and would keep the key too. */
export const refuseKeys = (...texts: ReadonlyArray<string>): Effect.Effect<void, Refused> => {
  const refused = refuseSecrets(texts.join("\n"))
  return refused === undefined ? Effect.void : Effect.fail(refused)
}

export const nowTime = Effect.map(Clock.currentTimeMillis, (millis) => Time.make(new Date(millis).toISOString()))

/** The text as it is typed after a command, less the new line that a shell adds at its end. */
export const asWritten = (text: string): string => text.replace(/\r?\n$/, "")

/** What a message can carry of a text that is whole in its record. */
export const forMessage = (text: string, record: string, extra = 0): string => {
  const most = longestBody - 200 - extra
  return text.length <= most ? text : `${text.slice(0, most)}…\n\nThe rest of it is in \`${record}\`.`
}
