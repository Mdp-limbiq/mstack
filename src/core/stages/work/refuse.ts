import { DateTime, Effect } from "effect"
import { Refused } from "../../schema/errors.ts"
import { Day } from "../../schema/ids.ts"
import { refuseMessageText } from "../../schema/message-text.ts"
import { refusals } from "../../schema/rule.ts"
import type { Rule } from "../../schema/rule.ts"
import { refuseSecrets } from "../../schema/secrets.ts"

export const refuse = (rule: string, says: string, satisfy: string) => new Refused({ rule, says, satisfy })

/** Every fault of the first rule that is broken, in one refusal. */
export const hold = Effect.fnUntraced(function*<A>(rules: ReadonlyArray<Rule<A>>, value: A) {
  const today = Day.make(DateTime.formatIso(yield* DateTime.now).slice(0, 10))
  const broken = refusals(rules, value, today)
  const [first] = broken
  if (first === undefined) return
  const says = broken.filter(({ rule }) => rule === first.rule).map((one) => one.says).join("; ")
  return yield* refuse(first.rule, says, first.satisfy)
})

/** A key that got into a record or a message stays in its history, so it is looked for before anything is written. */
export const holdNoKey = (text: string) => {
  const refused = refuseSecrets(text)
  return refused === undefined ? Effect.void : Effect.fail(refused)
}

/** What somebody writes for another one to read, before it is kept anywhere. */
export const holdText = (text: string, satisfy: string) => {
  if (text.trim() === "") return Effect.fail(refuse("empty-text", "the text is empty", satisfy))
  const refused = refuseMessageText(text)
  return refused === undefined ? Effect.void : Effect.fail(refused)
}
