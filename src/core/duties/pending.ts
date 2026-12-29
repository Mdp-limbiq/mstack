import { Clock, Effect, Option, Result } from "effect"
import { restoreArchitectures } from "../architectures/messages.ts"
import { shorten } from "../owner/titles.ts"
import { restoreFacts, Sweep } from "../pending/facts.ts"
import { announcement, dueAt, idOfPending, openPendings, subjectOf, textOf } from "../pending/now.ts"
import { readerOf, reasonFor, reminder } from "../pending/reason.ts"
import { canonical, sha256 } from "../schema/hash.ts"
import type { Time } from "../schema/ids.ts"
import { printMessageBody } from "../schema/message-text.ts"
import { under } from "../schema/records/record.ts"
import { duty } from "../services/duties.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { inOneMessage } from "./state/in-one-message.ts"
import { raiseFlag } from "./state/raise-flag.ts"

/** Each report or answer starts a fresh attempt, even if no sweep saw the question. */
const progress = Effect.fnUntraced(function*(all: ReadonlyArray<KeptRecord<"pending">>) {
  const records = yield* Records
  const readings = all.flatMap((work) => {
    const reader = readerOf(work)
    if (reader === undefined) return []
    const { state, closed } = work.value.header
    return [{ architecture: reader.architecture, id: work.id, waiting: state === "open", at: closed?.at }]
  })
  const questions = (yield* records.list("decision")).flatMap(({ id, value }) => {
    const { kind, state, answer, architecture } = value.header
    if (kind !== "method" || state === "drafted") return []
    // Earlier questions put the path of the proposal first in the case, before its fenced contents.
    const name = architecture ?? /^architecture\/adr\/([^/\n]+)\.md\n\n`{3,}markdown\n/.exec(under(value, "Caso"))?.[1]
    if (name === undefined) return []
    return [{ architecture: name, id, waiting: state === "asked", at: answer?.at === "not recorded" ? undefined : answer?.at }]
  })
  return (name: string, rev: number, given: Time) => {
    const readers = readings.filter(({ architecture }) => architecture === name)
    const owner = questions.filter(({ architecture }) => architecture === name)
    const waits = owner.some(({ waiting }) => waiting) ? "owner" as const
      : readers.some(({ waiting }) => waiting) ? "reply" as const : undefined
    let since = given
    const changes: string[] = []
    for (const { id, waiting, at } of [...readers, ...owner]) {
      if (!waiting && (at === undefined || at < given)) continue
      if (at !== undefined && at > since) since = at
      changes.push(canonical([id, waiting, at]))
    }
    return {
      since,
      ...(waits === undefined ? {} : { waits_for: waits }),
      ...(changes.length === 0 ? {} : { revision: sha256(canonical([rev, changes.sort()])) })
    }
  }
})

export default duty({
  kind: "pending",
  owes: Effect.gen(function*() {
    yield* restoreArchitectures
    const sweep = Option.getOrUndefined(yield* Effect.serviceOption(Sweep))
    // A failure to read the base must not hide work left by a role or wake anyone on stale facts.
    const facts = sweep === undefined ? undefined : yield* Effect.result(restoreFacts(sweep))
    if (facts !== undefined && Result.isFailure(facts)) {
      yield* raiseFlag(yield* Store, {
        facts: ["duties", facts.failure.message], subject: "duties",
        text: `Cannot determine pending work from the current facts: ${facts.failure.message}`
      })
    }
    const now = yield* Clock.currentTimeMillis
    const { open, closedWork } = yield* openPendings(sweep !== undefined, facts !== undefined && Result.isFailure(facts))
    const due = open.filter(({ value }) => dueAt(value.header, now))
    const replies = yield* Effect.cached(progress([...open, ...closedWork]))
    return yield* Effect.forEach(due, Effect.fnUntraced(function*(one) {
      const { id, value } = one
      const reason = yield* reasonFor(one)
      const { holder, by, given_at, rev } = value.header
      const answers = reason?.deciding === undefined ? undefined : (yield* replies)(reason.deciding, rev, given_at)
      const since = answers?.since ?? given_at
      const read = `(${shorten(textOf(value))}). Read it with \`record_get\``
      return {
        address: holder,
        subject: subjectOf(id),
        ...answers,
        since: by !== null && Date.parse(by) > Date.parse(since) ? by : since,
        facts: { rev },
        also: reason === undefined ? `${read} and say what you did with \`pending_done ${id}\`` : `${reminder(reason.text)} Read it with \`record_get\``
      }
    }))
  }),
  says: ({ subject, also }) => `${subject} ${also}`,
  message: Effect.fnUntraced(function*({ subject }) {
    const id = idOfPending(subject)
    const work = yield* (yield* Records).get("pending", id)
    const reason = yield* reasonFor(work)
    const message = announcement(id, work.value)
    const { body } = message
    const text = yield* inOneMessage(yield* Store, reason?.text ?? body.text, (part) =>
      Result.getOrThrow(printMessageBody("pending", { ...body, text: part })).length)
    return { ...message, body: { ...body, text }, from: "supervisor" as const }
  })
})
