import { Effect, Schema } from "effect"
import { Address } from "../schema/address.ts"
import { dutyId, dutyMessageId, dutyRevision } from "../schema/duties.ts"
import { Unavailable } from "../schema/errors.ts"
import { canonical, uuidV5 } from "../schema/hash.ts"
import { Uuid } from "../schema/ids.ts"
import { infraFacts } from "../schema/infra-events.ts"
import type { InfraEventKind, InfraFacts } from "../schema/infra-events.ts"
import type { InfraEventRow } from "../schema/tables/index.ts"
import { fit } from "../stages/say/fit.ts"
import type { NewMessage, NewMessageOf, ProjectWrites } from "../services/store.ts"
import { infrastructureCto } from "./route.ts"

// What production asks of who answers for infrastructure. Each row of `infra_event` is owed until somebody answers it.

/** Who answers for infrastructure: the message of an event goes there, and its duty. */
export const answersFor = infrastructureCto

const events = Uuid.make("0c7f6d0e-52b9-5a43-9d0b-6b1f0e8a7c15")

/** The same event has the same id, also in a store that was made again: `infrastructure/state.md` names the ones that were answered. */
export const eventId = (kind: InfraEventKind, subject: string, what: unknown): Uuid => uuidV5(events, canonical([kind, subject, what]))

const schemas = Object.fromEntries(Object.entries(infraFacts).map(([kind, fields]) => [kind, Schema.Struct(fields)])) as unknown as {
  readonly [K in InfraEventKind]: Schema.Codec<InfraFacts<K>, unknown>
}

export type TriggerFacts = InfraFacts<"trigger.near">

/** An event with the facts of its kind. */
export type InfraEvent = { readonly [K in InfraEventKind]: { readonly kind: K; readonly id: Uuid; readonly subject: string; readonly facts: InfraFacts<K> } }[InfraEventKind]

export const readEvent = ({ facts, id, kind, subject }: Pick<InfraEventRow, "facts" | "id" | "kind" | "subject">) =>
  Schema.decodeUnknownEffect(schemas[kind] as Schema.Codec<InfraFacts, unknown>)(facts).pipe(
    Effect.mapBoth({
      onSuccess: (its) => ({ kind, id, subject, facts: its }) as InfraEvent,
      onFailure: ({ message }) => new Unavailable({ needs: `the facts of the event ${id}`, says: message })
    })
  )

/** The facts of the duty `infrastructure`. A value that is `full` now is said again. */
export const owedFacts = ({ facts, id, kind }: InfraEvent) => ({ event: id, kind, full: kind === "trigger.near" && facts.reached === "full", rev: null })

/** The general CTO is told of these too, and is not woken. */
const copied: ReadonlySet<InfraEventKind> = new Set(["deploy.failed", "leak.detected", "spend.over"])
const generalCto = Address.make("general-cto")

/** What the program and the duty send. It has one id both times, so it is written once. */
export const eventMessage = (event: InfraEvent): NewMessage => {
  const { facts, id, kind, subject } = event
  return fit({
    kind,
    id: dutyMessageId({
      duty: dutyId({ kind: "infrastructure", subject, address: answersFor }),
      revision: dutyRevision("infrastructure", owedFacts(event)),
      given: 0,
      attempt: 0
    }),
    from: kind === "goal.changed" ? Address.make(facts.by) : "supervisor",
    to: answersFor,
    ...(copied.has(kind) ? { copy_to: generalCto } : {}),
    subject,
    body: { event: id, ...facts }
  } as NewMessageOf<InfraEventKind>, { all: "the row of the event, that `mstack brief infrastructure-cto` prints" }) as NewMessage
}

/** Keep each event once. Only a new one with no previous acknowledgment sends a message. */
export const tellEvent = Effect.fnUntraced(function*(tx: ProjectWrites, event: InfraEvent, did?: string) {
  const { facts, id, kind, subject } = event
  if ((yield* tx.row("infra_event", { id })) !== undefined) return false
  yield* tx.insert("infra_event", {
    id, kind, subject, facts: facts as unknown as InfraEventRow["facts"], at: tx.at,
    answered_at: did === undefined ? null : tx.at, did: did || null
  })
  if (did !== undefined) return false
  yield* tx.send(eventMessage(event))
  return true
})

/** `<stage>/<id>`, the subject of a trigger. */
export const subjectOfTrigger = (stage: string, trigger: string) => `${stage}/${trigger}`

export const didMove = (entered: string) => `The project moved to \`${entered}\``

/** Closes the triggers of a stage that nobody answered, with what was done about them. */
export const answerTriggers = Effect.fnUntraced(function*(tx: ProjectWrites, stage: string, did: string) {
  const open = (yield* tx.rows("infra_event", { kind: "trigger.near", answered_at: null })).filter(({ subject }) => subject.startsWith(subjectOfTrigger(stage, "")))
  if (open.length === 0) return
  yield* tx.update("infra_event", { id: { in: open.map(({ id }) => id) }, answered_at: null }, { answered_at: tx.at, did })
})
