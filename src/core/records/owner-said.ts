import { Effect } from "effect"
import { Refused } from "../schema/errors.ts"
import { levelOf } from "../schema/records/decision.ts"
import type { Project } from "../schema/records/index.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, ValueOf } from "../services/records.ts"

/** One from the old system may not say when. It is older than any that says it. */
const answeredAt = ({ header: { answer } }: ValueOf<"decision">) => answer === null || answer.at === "not recorded" ? "" : answer.at

const optionsOf = ({ header: { options } }: ValueOf<"decision">) => options === "not recorded" ? [] : options

/** From the oldest to the newest. One that changes an earlier decision about the level is about it, whatever its options say. */
const aboutLevel = (decisions: ReadonlyArray<KeptRecord<"decision">>) => {
  const about = new Map<string, KeptRecord<"decision">>()
  for (const one of decisions.toSorted((a, b) => (answeredAt(a.value) < answeredAt(b.value) ? -1 : 1))) {
    const { replaces, state } = one.value.header
    if (state !== "answered") continue
    if (optionsOf(one.value).some((option) => levelOf(option) !== undefined) || (replaces !== undefined && about.has(replaces))) about.set(one.id, one)
  }
  return [...about.values()]
}

/** The last answer about the level is the one that holds. One in the owner's own words is none of the options, and opens nothing. */
export const refuseLevel = Effect.fnUntraced(function*(before: Project | undefined, after: Project) {
  if (before === undefined || before.level === after.level) return
  const last = aboutLevel(yield* (yield* Records).list("decision")).at(-1)
  const answer = last?.value.header.answer
  const option = last === undefined ? undefined : optionsOf(last.value).find(({ key }) => key === answer?.key)
  if (option !== undefined && levelOf(option) === after.level) return
  return yield* new Refused({
    rule: "level-without-decision",
    says: last === undefined
      ? `the level goes from ${before.level} to ${after.level}, and the owner answered no question about it`
      : `the level goes to ${after.level}, and in ${last.id} the owner ${
        option === undefined ? `answered in their own words: «${answer?.words}»` : `chose «${option.text}», that does not set it`
      }`,
    satisfy: `Ask with \`ask-owner\`. The option that takes it there has \`sets: { level: ${after.level} }\`, and the one that leaves it ` +
      `has \`sets: { level: ${before.level} }\`. Write it when the owner chose the first one`
  })
})
