import { DateTime, Effect } from "effect"
import { slugOf } from "../owner/titles.ts"
import type { Call } from "../program/contract.ts"
import type { research } from "../program/contracts/research.ts"
import type { InputOf } from "../program/fields.ts"
import type { Address } from "../schema/address.ts"
import { lowerHeadings } from "../schema/body.ts"
import { uuidV5 } from "../schema/hash.ts"
import { DatedId } from "../schema/ids.ts"
import { Records } from "../services/records.ts"
import type { NewRecord } from "../services/records.ts"
import { Store } from "../services/store.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdNoKey, refuse } from "../stages/work/refuse.ts"
import { writeFresh } from "../stages/work/write.ts"
import { askedMessage } from "./messages.ts"
import { modelOfAsker, secondOpinion } from "./second-opinion.ts"

type Given = InputOf<(typeof research)["forms"]["ask"]["input"]>

/** Check the whole call before any question becomes a duty. */
const hold = Effect.fnUntraced(function*(questions: Given["questions"]) {
  if (questions.length === 0) return yield* refuse("no-questions", "there is no question", "Give one JSON for each question, one in each line")
  for (const [at, { known, question }] of questions.entries()) {
    const which = questions.length === 1 ? "it" : `the question ${at + 1}`
    if (!/[\p{L}\p{N}]/u.test(question)) return yield* refuse("research-question", `${which} asks nothing`, "Write in `question` what has to be found out")
    yield* holdNoKey(question)
    yield* holdNoKey(known)
  }
})

/** One that is of nobody else than who asks is no second opinion, and who asks would not know it. */
const holdOther = Effect.fnUntraced(function*(questions: Given["questions"], asker: Address) {
  const at = questions.findIndex(({ model }) => model === "other")
  if (at === -1) return
  const project = (yield* (yield* Records).get("project")).value.header
  if (secondOpinion(project, asker) !== undefined) return
  return yield* refuse(
    "research-question",
    `the question ${at + 1} asks for a second opinion, and the project has no other model than yours${modelOfAsker(project, asker) === undefined ? "" : `, ${modelOfAsker(project, asker)}`}`,
    "Leave `model` out, or have another model in `roles` of the project first"
  )
})

/** `<today>-<its first words>`, and `-2` when that one is there. */
const freeId = (taken: Set<string>, question: string, today: string): DatedId => {
  const name = `${today}-${slugOf(question) || "question"}`
  for (let count = 1;; count += 1) {
    const id = count === 1 ? name : `${name}-${count}`
    if (taken.has(id)) continue
    taken.add(id)
    return DatedId.make(id)
  }
}

/** Each question gets its own address. Only a retry of the same call can reuse it. */
export const askResearch = Effect.fnUntraced(function*({ questions }: Given, by: RoleCaller, call: Call) {
  yield* hold(questions)
  yield* holdOther(questions, by.address)
  const records = yield* Records
  const today = DateTime.formatIso(yield* DateTime.now).slice(0, 10)
  const retry = call.kept?.()
  let asked: ReadonlyArray<{ readonly id: DatedId; readonly question: string }> = []

  yield* writeFresh(Effect.gen(function*() {
    const all = yield* records.list("research")
    const taken = new Set(all.map(({ id }) => id))
    const news: Array<NewRecord> = []
    asked = questions.map(({ question, known, model = "any" }, index) => {
      const key = retry === undefined ? undefined : uuidV5(call.requestId, `${by.address}/${retry.input_hash}/${index}`)
      const before = key === undefined ? undefined : all.find(({ value }) => value.header.asked_in === key)
      if (before !== undefined) return { id: before.id as DatedId, question }
      const id = freeId(taken, question, today)
      news.push({
        kind: "research",
        id,
        rev: 0,
        value: {
          header: {
            format: "2.0",
            rev: 1,
            state: "asked",
            asked_by: by.address,
            known,
            model,
            ...(key === undefined ? {} : { asked_in: key })
          },
          before: "",
          sections: [{ heading: "Question", text: `\n${lowerHeadings(question.trim(), 3)}\n` }, { heading: "Answer", text: "" }]
        }
      })
      return { id, question }
    })
    if (news.length === 0) return undefined
    return { records: news, message: `Ask ${news.length === 1 ? news[0]!.id : `${news.length} questions`}`, by: by.address }
  }))

  const waiting = yield* Effect.forEach(asked, ({ id }) => records.get("research", id))
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      for (const one of waiting) if (one.value.header.state === "asked") yield* tx.send(askedMessage(one))
      const row = call.kept?.(...asked)
      if (row !== undefined) yield* tx.keepCall(row)
    })
  )
  return asked
})
