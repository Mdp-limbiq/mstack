import { Effect } from "effect"
import { findAddress, isNobody } from "../../core/addresses.ts"
import { parseAddress } from "../../core/schema/address.ts"
import type { Address } from "../../core/schema/address.ts"
import { attemptMessages, dutyKinds } from "../../core/schema/duties.ts"
import { ChangeName } from "../../core/schema/ids.ts"
import { endedStages } from "../../core/schema/stages.ts"
import type { InboxRow, SessionRow } from "../../core/schema/tables/index.ts"
import { readingFor } from "../../core/architectures/reading.ts"
import { isHeldBy } from "../../core/infrastructure/state.ts"
import { isAskOver } from "../../core/product/now.ts"
import { Records } from "../../core/services/records.ts"
import { Stages } from "../../core/services/stages.ts"
import { Store } from "../../core/services/store.ts"
import type { ProjectStore, ProjectTables, ProjectWrites, Reads } from "../../core/services/store.ts"
import { verdictOf } from "../../core/stages/facts/last.ts"

// When what a session is for is over, and what is left of it then.

const hasEnded = (reads: Reads<ProjectTables>, change: ChangeName) =>
  Effect.map(reads.row("change", { name: change, state: { in: endedStages } }), (row) => row !== undefined)

/** What a researcher, an architect, the product role and the documenter are for, that no change says. */
const isOverFor = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, address: Address) {
  const records = yield* Records
  const parts = parseAddress(address)
  if (parts.role === "researcher") return (yield* records.find("research", parts.research))?.value.header.state !== "asked"
  if (parts.role === "architect") {
    const state = (yield* records.find("architecture", parts.architecture))?.value.header.state
    return state !== "drafting" && state !== "proposed"
  }
  // Its session ends each time that it answers: the next round is of a new one
  if (parts.role === "product") return (yield* records.find("product-ask", parts.ask))?.value.header.state !== "asked"
  if (parts.role !== "documenter") return false
  // One session for each update: its change ended since it started
  const started = yield* reads.row("event", { kind: "session.started", subject: address }, { order: ["-seq"] })
  return started !== undefined && (yield* reads.row("change", { writer: address, ended_at: { after: started.at } })) !== undefined
})

/** A wake of the infrastructure CTO is one turn, and more only while it left something of it undone: the next one is of a new session. */
const isWakeOver = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, { id, turn }: Pick<SessionRow, "id" | "turn">) {
  if (turn === 0 || (yield* (yield* Records).find("infrastructure-state")) === undefined) return false
  // What is still `given` is of a turn that did not end well, and waits again for the next session
  return (yield* reads.row("inbox", { given_to: id, state: "given" })) === undefined && !(yield* isHeldBy(id))
})

/** A reviewer ends with its verdict, a researcher and the product role with their answer, and all that work in a change with the change. The others go on. */
export const isDone = Effect.fnUntraced(function*(reads: ProjectStore | ProjectWrites, { address, change, id, role, turn }: Pick<SessionRow, "address" | "change" | "id" | "role" | "turn">) {
  if (change !== null && (yield* hasEnded(reads, change))) return true
  if (yield* isOverFor(reads, address)) return true
  if (role === "infrastructure-cto") return yield* isWakeOver(reads, { id, turn })
  if (role !== "reviewer") return false
  if (change === null) return (yield* readingFor(address)) === undefined
  const review = yield* reads.row("review", { session: id, state: "running" })
  if (review === undefined) return true
  if (change === null || review.scope !== "repair" || (yield* reads.row("direction", { change, one_more: true })) === undefined) return false
  const now = yield* (yield* Stages).of(change, "at" in reads ? reads : undefined)
  const resolution = now.facts.reviewResolution
  return resolution !== undefined && (resolution.state !== "confirming" || now.stage !== "reviewing" || review.submission !== now.facts.last?.number)
})

/** Nobody else can give the review that it had. */
export const endSession = Effect.fnUntraced(function*(tx: ProjectWrites, { address, id }: Pick<SessionRow, "address" | "id">, end_reason: string) {
  yield* tx.update("session", { id }, { state: "ended", wanted: "stop", end_reason })
  const stop = tx.update("review", { session: id, state: "running" }, { state: "stopped", at: tx.at })
  const review = yield* tx.row("review", { session: id, subject_kind: "change", state: "running" })
  const change = review === undefined ? undefined : ChangeName.make(review.subject)
  if (change !== undefined && (yield* tx.row("direction", { change, one_more: true })) !== undefined) {
    yield* (yield* Stages).announce(tx, change, stop)
  } else {
    yield* stop
  }
  yield* tx.event({ actor: "supervisor", kind: "session.ended", subject: address, data: { session: id, address, reason: end_reason } })
})

/** What asks for something that is over. False: nobody new is wanted for it. */
const dropOver = Effect.fnUntraced(function*(address: Address, over: ReadonlyArray<InboxRow>, subject: string, reason: string) {
  if (over.length > 0) {
    yield* (yield* Store).transaction((tx) =>
      Effect.forEach(over, ({ message }) =>
        Effect.andThen(
          tx.update("inbox", { address, message, state: "waiting" }, { state: "dropped" }),
          tx.event({ actor: "supervisor", kind: "message.dropped", subject, data: { message, address, reason } })
        ), { discard: true })
    )
  }
  return false
})

interface Over {
  readonly subject: string
  readonly reason: string
  /** Of what waits, what asks for the part that is over. */
  readonly drops: (row: InboxRow) => boolean
}
const all = () => true

/** What asks for a reading, including the reminder when its first message was lost. */
const asksForReading = (subject: "architecture" | "change") =>
  new Set([...attemptMessages, ...Object.values(dutyKinds).flatMap((one) => one.reading && one.subject === subject ? one.announced_by : [])])

const changeAsks = asksForReading("change")

/** What an address with no session is for, when it is over: undefined while a new session is wanted for it. It drops nothing. */
const overFor = Effect.fnUntraced(function*(address: Address) {
  const store = yield* Store
  const parts = parseAddress(address)
  const over = (subject: string, reason: string, drops: Over["drops"] = all): Over => ({ subject, reason, drops })
  if (parts.role === "architect" || parts.role === "researcher") {
    return (yield* isOverFor(store, address)) ? over("architecture" in parts ? parts.architecture : parts.research, `the work of ${address} ended`) : undefined
  }
  if (parts.role === "product") {
    const ask = yield* (yield* Records).find("product-ask", parts.ask)
    // The one that stops its turn is of who stops turns, that marks it done
    return ask !== undefined && !isAskOver(ask) ? undefined : over(parts.ask, `the work of ${address} ended`, ({ wakes }) => wakes !== "stops")
  }
  if (parts.role === "line-cto") {
    // What was answered stays in its record, and what is owed there is of the general CTO: nothing that waits needs a session
    return isNobody(yield* findAddress(address)) ? over(parts.line, `nobody is at ${address}`) : undefined
  }
  if (parts.role === "architecture-reviewer") {
    return (yield* readingFor(address)) === undefined ? over(parts.architecture, "This reading ended") : undefined
  }
  if (!("change" in parts)) return undefined
  const { change, role } = parts
  if (yield* hasEnded(store, change)) return over(change, `${change} ended`)
  if (role !== "reviewer") return undefined
  const { stage, facts } = yield* (yield* Stages).of(change)
  if (stage === "reviewing") return undefined
  // Checks can open this review without the writer. After a pass they can open the queue.
  const beforeReview = stage === "checking" && verdictOf(facts) === undefined
  return over(change, `${change} is not waiting for a review`, ({ kind }) => kind === "question" ? !beforeReview : changeAsks.has(kind))
})

/**
 * Whether an address with no session is to have a new one for what waits. Its change may have ended, or its review may
 * have been given: then those messages are dropped. `waiting` is read before, so that one that arrives now is not among them.
 */
export const isWanted = Effect.fnUntraced(function*(address: Address, waiting: ReadonlyArray<InboxRow>) {
  const over = yield* overFor(address)
  return over === undefined || (yield* dropOver(address, waiting.filter(over.drops), over.subject, over.reason))
})

/**
 * Whether a message that was dropped may wait again for an address with no session. One that `isWanted` dropped would be
 * dropped again in the same pass, with its event, for as long as its duty is owed: it comes back when the address is wanted.
 */
export const isStillFor = (address: Address) => Effect.map(overFor(address), (over) => over === undefined)
