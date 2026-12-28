import { Effect } from "effect"
import { ownerText } from "../../owner-text/index.ts"
import { decisionHash } from "../owner/marks.ts"
import { sha256 } from "../schema/hash.ts"
import type { DatedId } from "../schema/ids.ts"
import { OwnerText } from "../services/owner-text.ts"
import { Records } from "../services/records.ts"
import { refuse } from "../stages/work/refuse.ts"
import { pointsNamed } from "./handed.ts"
import { architectureNow } from "./now.ts"
import { inBlock } from "./proposed.ts"

/** The question includes the actual files, including reader reports, corrections and the named point revisions. */
export const architectureQuestion = Effect.fnUntraced(function*(id: DatedId) {
  const { record } = yield* architectureNow(id)
  if (record.value.header.state !== "proposed") return yield* refuse("no-such-architecture", `${id} is still a draft`, "Wait for its proposal")
  const files = [record, ...yield* pointsNamed(record.value.header.points)]
  const text = files.map(({ path, text }) => path + "\n" + inBlock(text)).join("\n").trim()
  const project = yield* (yield* Records).get("project")
  const { question, options } = yield* Effect.flatMap(OwnerText, (all) => all.group("architectures")).pipe(Effect.provide(ownerText(project.value.header.owner_language)))
  return { kind: "method" as const, architecture: id, question: question(id, sha256(text).slice(0, 16)), options, case: text }
})

/** Only answer records written by the owner's side can carry the approval. Compare all displayed bytes again under the write lock. */
export const approval = Effect.fnUntraced(function*(id: DatedId, decision: DatedId | undefined) {
  const records = yield* Records
  const found = decision === undefined ? undefined : yield* records.find("decision", decision)
  const answer = found?.value.header.answer
  if (decision === undefined || found === undefined || found.value.header.state !== "answered" || answer?.key !== "A" ||
      (yield* records.list("decision")).some(({ value }) => value.header.replaces === decision && value.header.state !== "withdrawn")) {
    return yield* refuse("waits-for-owner", `${id} needs the owner's approval`, "Use ask-owner with architecture, then decide with --decision after the owner approves")
  }
  const expected = yield* architectureQuestion(id)
  const value = { before: `# ${expected.question}\n\n`, sections: [{ heading: "Caso", text: expected.case }], header: { ...found.value.header, options: expected.options } }
  if (decisionHash(found.value) !== decisionHash(value)) {
    return yield* refuse("text-changed", `The answer to ${decision} is not for this text of the architecture`, "Show the current proposal with ask-owner")
  }
  return { by: "owner" as const, words: answer.words, decision }
})
