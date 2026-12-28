import { Effect } from "effect"
import type { Day } from "../schema/ids.ts"
import { dueOf } from "../schema/records/credentials.ts"
import { Records } from "../services/records.ts"
import { eventId } from "./events.ts"
import type { InfraEvent } from "./events.ts"

// The days when a credential has to be changed and when a copy has to be restored once to see that it works. The supervisor
// puts the ones to come in the schedule of dsh, and one that came is an event.

export interface DateDue {
  readonly due: Day
  readonly event: InfraEvent
}

const ofCredentials = Effect.gen(function*() {
  const all = (yield* (yield* Records).find("credentials"))?.value.header.credentials ?? []
  return all.flatMap((one): ReadonlyArray<DateDue> => {
    const due = dueOf(one)
    if (due === undefined) return []
    const facts = { due, how: one.rotation?.how ?? "The inventory does not say how", by: one.revoke.by }
    // The one of production and the one of the tests may have one name
    const id = eventId("credential.due", one.name, { due, environment: one.environment })
    return [{ due, event: { kind: "credential.due", id, subject: one.name, facts } }]
  })
})

const ofDrills = Effect.map(Effect.flatMap(Records, (records) => records.list("runbook")), (all) =>
  all.flatMap(({ id: subject, value: { header: { drill } } }): ReadonlyArray<DateDue> => {
    if (drill === undefined) return []
    const { due, last, showed } = drill
    return [{ due, event: { kind: "restore.due", id: eventId("restore.due", subject, { due }), subject, facts: { due, last, showed } } }]
  }))

/** Every date that the records have, the nearest first. */
export const datesOf = Effect.map(Effect.all([ofCredentials, ofDrills]), (all) =>
  all.flat().sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.event.subject.localeCompare(b.event.subject))))
