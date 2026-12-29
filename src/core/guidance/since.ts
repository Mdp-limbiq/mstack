import { Effect, Result, Schema } from "effect"
import type { Address } from "../schema/address.ts"
import { MessageEvent } from "../schema/events.ts"
import type { Time } from "../schema/ids.ts"
import { titleOf } from "../schema/body.ts"
import { readMessageBody } from "../schema/message-text.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import type { EventRow, InboxRow } from "../schema/tables/index.ts"
import { fact } from "./known.ts"
import type { Known } from "./known.ts"
import { code } from "./words.ts"

// "Since your last turn": what changed for one address, the newest first.

const mostLines = 10

/** When its last turn ended. For the owner's chat, that has no session here, the last thing that it did or showed. */
const lastTurn = Effect.fnUntraced(function*({ address, role }: Pick<Known, "address" | "role">) {
  const store = yield* Store
  const sessions = yield* store.rows("session", { address })
  const used = yield* store.row("usage", { session: { in: sessions.map(({ id }) => id) }, purpose: "turn" }, { order: ["-at"] })
  const did = yield* store.row("event", { actor: address }, { order: ["-seq"] })
  const shown = role === "controller" ? yield* store.row("shown", {}, { order: ["-at"] }) : undefined
  return [used?.at, did?.at, shown?.at].filter((at): at is Time => at !== undefined).toSorted().at(-1)
})

type Says = (event: EventRow) => Effect.Effect<string | undefined, Effect.Error<ReturnType<typeof titleOfChange>>, Records | Store>

/** With no internal name, for the owner's chat. */
const titleOfChange = Effect.fnUntraced(function*(name: string) {
  const records = yield* Records
  const change = yield* records.find("change", name)
  const item = change?.value.header.item
  const found = item == null ? undefined : yield* records.find("backlog", item)
  return found === undefined ? undefined : titleOf(found.value)
})
const titleOfRequest = Effect.fnUntraced(function*(id: string) {
  const found = yield* (yield* Records).find("request", id)
  return found === undefined ? undefined : titleOf(found.value)
})

const always = (text: string): Says => () => Effect.succeed(text)
const says = (text: (subject: string) => string): Says => ({ subject }) => Effect.succeed(text(code(subject)))

const isSent = Schema.is(MessageEvent)

/** The program supplied the line for the brief, both before and after delivery. */
export const happenedLine = Effect.fnUntraced(function*({ body_path, body_sha256 }: Pick<InboxRow, "body_path" | "body_sha256">) {
  const text = yield* (yield* Store).readText({ path: body_path, sha256: body_sha256 }).pipe(Effect.orElseSucceed(() => ""))
  return Result.getOrUndefined(readMessageBody("happened", text))?.line
})

/** A request and an ask may have one id, so what ended is read in what was sent, and not by its subject. */
const sheetIsOver: Says = Effect.fnUntraced(function*({ data, subject }) {
  const store = yield* Store
  const sent = isSent(data) ? yield* store.row("outbox", { message: data.message }) : undefined
  if (sent === undefined) return undefined
  const text = yield* store.readText({ path: sent.body_path, sha256: sent.body_sha256 }).pipe(Effect.orElseSucceed(() => ""))
  const body = Result.getOrUndefined(readMessageBody("product.closed", text))
  if (body === undefined) return undefined
  if (body.outcome === "dropped") return `${code(subject)} was dropped.`
  const isTrial = (yield* (yield* Records).find("product-ask", body.ask))?.value.header.for === "trial"
  return isTrial ? `The owner answered the trial of ${code(subject)}.` : `The owner closed the sheet for ${code(subject)}.`
})

/** What was sent to a role of the team, or copied to it. */
const ofTheTeam: Readonly<Record<string, Says>> = {
  "change.merged": says((change) => `${change} merged.`),
  "change.abandoned": says((change) => `${change} was abandoned.`),
  "review.failed": says((change) => `A review of ${change} failed.`),
  "research.answered": says((question) => `The question ${question} has its answer.`),
  "product.answered": says((ask) => `The product role answered ${ask}.`),
  "product.closed": sheetIsOver,
  "deploy.failed": says((release) => `The release ${release} failed, or was refused.`),
  "leak.detected": says((credential) => credential === "`unknown`" ? "A credential leaked, and nobody knows yet which one." : `The credential ${credential} leaked.`),
  "spend.over": says((provider) => `The bill of ${provider} passed the cost of the stage.`),
  "decision.answered": says((decision) => `The owner answered ${decision}.`),
  "request.confirmed": says((request) => `The owner confirmed the request ${request}.`),
  "request.returned": says((request) => `The request ${request} came back: it did not hold.`)
}

/** What is of everybody. */
const accounts: Readonly<Record<string, Says>> = {
  "account.low": says((account) => `The account ${account} has little quota left.`),
  "account.spent": says((account) => `The account ${account} ran out of quota.`),
  "account.open": says((account) => `The account ${account} has quota again.`)
}

const ofTheOwner: Readonly<Record<string, Says>> = {
  "account.low": always("An account has little quota left."),
  "account.spent": always("An account ran out of quota."),
  "account.open": always("An account has quota again."),
  "change.merged": ({ subject }) => Effect.map(titleOfChange(subject), (title) => title === undefined ? undefined : `${title.replace(/\.$/, "")} merged.`),
  "request.done": ({ subject }) => Effect.map(titleOfRequest(subject), (title) => `The request «${title ?? subject}» is finished. It is in the inbox.`)
}

/** Every message leaves one event, whoever it is for. */
const sentTo = Effect.fnUntraced(function*({ data }: EventRow, address: Address) {
  if (!isSent(data)) return undefined
  const message = yield* (yield* Store).row("outbox", { message: data.message })
  return message?.address === address || message?.copy_to === address ? message : undefined
})

export const sinceOf = Effect.fnUntraced(function*(known: Pick<Known, "address" | "role">) {
  const from = yield* lastTurn(known)
  if (from === undefined) return undefined
  const its: Readonly<Record<string, Says>> = {
    ...known.role === "controller" ? ofTheOwner : { ...ofTheTeam, ...accounts },
    happened: Effect.fnUntraced(function*(event) {
      const message = yield* sentTo(event, known.address)
      return message === undefined ? undefined : yield* happenedLine(message)
    })
  }
  const kinds = Object.keys(its) as ReadonlyArray<EventRow["kind"]>
  const events = yield* (yield* Store).rows("event", { kind: { in: kinds }, at: { after: from }, actor: { not: known.address } }, { order: ["-seq"] })
  const lines = new Set<string>()
  for (const event of events) {
    if (lines.size === mostLines) break
    if (event.kind in ofTheTeam && known.role !== "controller" && !(yield* sentTo(event, known.address))) continue
    const line = yield* its[event.kind]!(event)
    if (line !== undefined) lines.add(line)
  }
  return lines.size === 0 ? undefined : fact([...lines].map((line) => `- ${line}`).join("\n"), "the events since its last turn")
})
