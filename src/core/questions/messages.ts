import { Schema } from "effect"
import { Address, printAddress } from "../schema/address.ts"
import { printBody } from "../schema/body.ts"
import type { Body } from "../schema/body.ts"
import { dutyId, dutyMessageId, dutyRevision } from "../schema/duties.ts"
import { sha256, uuidV5 } from "../schema/hash.ts"
import { Uuid } from "../schema/ids.ts"
import type { DatedId } from "../schema/ids.ts"
import { under } from "../schema/records/record.ts"
import type { KeptRecord } from "../services/records.ts"
import type { NewMessageOf } from "../services/store.ts"
import { isTooLong } from "../stages/say/fit.ts"

// The messages of a question of research. The program that writes the record sends them, and so does the supervisor when
// that program died in between: each one has the same id both times, so it is written once.

type Question = KeptRecord<"research">

export const researcherOf = (id: string): Address => printAddress({ role: "researcher", research: id as DatedId })

/** The question as it was asked: another one under the same name is another duty. */
export const factsOf = ({ value }: Question) => ({ question: sha256(under(value, "Question")) })

export const askedMessage = (one: Question): NewMessageOf<"research.asked"> => {
  const { asked_by, known } = one.value.header
  const address = researcherOf(one.id)
  const duty = dutyId({ kind: "research", subject: one.id, address })
  const cut = (most: number) => ({
    question: shorter(under(one.value, "Question"), most),
    known: shorter(known, most)
  })
  const message = {
    kind: "research.asked",
    from: asked_by,
    to: address,
    subject: one.id,
    id: dutyMessageId({ duty, revision: dutyRevision("research", factsOf(one)), given: 0, attempt: 0 })
  } as const
  return fitting((most) => ({ ...message, body: cut(most) }))
}

const answers = Uuid.make("2f0c9a5e-7d41-5b86-9c3a-6b1e4d7f8a02")

export const answerId = (id: string) => uuidV5(answers, id)

/** A 2.0.3 message may already have delivered this answer together with others. */
export const oldDelivery = ({ value: { header } }: Question) =>
  "group" in header && Schema.is(Uuid)(header.group) ? answerId(header.group) : undefined

/** Keep every heading after Answer and remove only the newline added by the record. */
export const answerOf = ({ sections }: Body) => {
  const at = sections.findIndex(({ heading }) => heading === "Answer")
  return at < 0 ? "" : printBody({ before: sections[at]!.text, sections: sections.slice(at + 1) }).slice(0, -1)
}

/** The recipient comes from this question alone, including when delivery is retried. */
export const answeredMessage = ({ id, path, value }: Question): NewMessageOf<"research.answered"> => {
  const question = under(value, "Question")
  const answer = answerOf(value)
  return fitting((most) => ({
    kind: "research.answered",
    from: "supervisor",
    to: value.header.asked_by,
    subject: id,
    id: answerId(id),
    body: { answers: [{ research: id as DatedId, question: shorter(question, most), answer: shorter(answer, most, path) }] }
  }))
}

const shorter = (text: string, most: number, path?: string): string =>
  text.length <= most ? text : `${text.slice(0, most)}…${path === undefined ? "" : ` All of it is in the record ${path}, and \`record get\` prints it.`}`

/** As much of each text as the board takes. */
const fitting = <M extends NewMessageOf<"research.asked"> | NewMessageOf<"research.answered">>(make: (most: number) => M): M => {
  const sizes = [Infinity, 4000, 3000, 2000, 1500, 1000, 700, 400, 200, 100, 40]
  for (const size of sizes) {
    const one = make(size)
    if (!isTooLong(one)) return one
  }
  return make(sizes.at(-1)!)
}
