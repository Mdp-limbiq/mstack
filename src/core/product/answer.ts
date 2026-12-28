import { Effect } from "effect"
import { alreadySo, carryOut, toDo } from "../owner/intents.ts"
import type { Call } from "../program/contract.ts"
import type { product } from "../program/contracts/product.ts"
import type { InputOf } from "../program/fields.ts"
import { Misused } from "../schema/errors.ts"
import type { DatedId } from "../schema/ids.ts"
import { answered } from "../schema/records/product-ask.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdNoKey, refuse } from "../stages/work/refuse.ts"
import { answeredMessage, answersTo } from "./messages.ts"
import { askOver, inSection, productOf } from "./now.ts"
import { answerSheet } from "./sheet.ts"

type ProductAnswered = InputOf<(typeof product)["forms"]["answer"]["input"]>

/** Of a question or a trial. */
const answerQuestion = Effect.fnUntraced(function*(id: DatedId, answer: string, { address }: RoleCaller, call: Call) {
  if (answer.trim() === "") return yield* refuse("empty-field", "`answer` is empty", "Write the answer, also when it is that the sheet does not say it")
  yield* holdNoKey(answer)
  const records = yield* Records
  const its = inSection(answer)
  const judge = Effect.gen(function*() {
    const ask = yield* records.get("product-ask", id)
    const { value } = ask
    if (value.header.state === "answered" && under(value, answered) === its.trim()) return alreadySo
    if (value.header.state !== "asked") return yield* refuse("already-answered", `\`${id}\` was answered, with another text`, "End your turn: that answer was sent")
    return toDo({
      by: address,
      says: `Answer ${id}`,
      records: [{
        kind: "product-ask",
        id,
        rev: value.header.rev,
        value: {
          ...value,
          header: { ...value.header, state: "answered" },
          sections: value.sections.map((one) => one.heading.trim() === answered ? { ...one, text: its } : one)
        }
      }],
      message: answeredMessage(ask, answer)
    })
  })
  return yield* carryOut(call, { kind: "product", subject: id }, judge, Effect.map(Effect.suspend(() => records.get("product-ask", id)), ({ value }) => ({
    id,
    state: value.header.state,
    to: answersTo(value.header) as string
  })))
})

export const answerProduct = Effect.fnUntraced(function*(given: ProductAnswered, by: RoleCaller, call: Call) {
  const { id } = given
  const ask = yield* (yield* Records).find("product-ask", id)
  if (by.address !== productOf(id) || ask === undefined) {
    return yield* refuse("not-your-ask", `${by.address} was not asked \`${id}\``, "Answer what your prompt asks, with its id")
  }
  const { for: its, state } = ask.value.header
  const key = its === "sheet" ? "text" : "answer"
  const text = given[key]
  if (text === undefined || given[key === "text" ? "answer" : "text"] !== undefined) {
    return yield* new Misused({ says: `Answer a ${its} with only \`${key}\`` })
  }
  if (state === "closed" || state === "dropped") return yield* askOver(ask)
  return its === "sheet" ? yield* answerSheet(id, text, by, call) : yield* answerQuestion(id, text, by, call)
})
