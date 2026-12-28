import { Effect, Schema } from "effect"
import type { Time } from "../schema/ids.ts"
import { Records } from "../services/records.ts"
import { eventId } from "./events.ts"
import type { InfraEvent } from "./events.ts"
import { Moment } from "./evidence.ts"
import type { EvidenceFile } from "./evidence.ts"
import { lineOf, MaybeLink, quote } from "./outside.ts"

// The credentials that the scan of the host of the repository saw. They make an event and no record, and nothing of here says
// more than a name of the inventory and a place.

const Line = Schema.Struct({ at: Moment, credential: Schema.NullOr(lineOf(100)), where: lineOf(300), link: MaybeLink })

export interface Leak {
  readonly at: Time
  readonly credential: string
  readonly where: string
  readonly link: string | null
}

const unknown = "unknown"

export const leaksFile: EvidenceFile<typeof Line.Type, Leak> = {
  name: "leaks.ndjson",
  one: "a leak",
  form: `{"at": "<when it was found>", "credential": "<its name in the inventory, or null>", "where": "<path and line, never the value>", "link": "https://…"}`,
  line: Line,
  keep: ({ at, credential, link, where }) => ({ at, credential: credential?.trim() ?? unknown, where, link: link ?? null }),
  written: ({ credential, link, where }) => [credential, where, link].join("\n"),
  isNeverQuoted: true
}

/** A name that the inventory does not have is not said: whoever wrote the job may have put there the key itself. */
export const eventsOfLeaks = Effect.fnUntraced(function*(all: ReadonlyArray<Leak>) {
  if (all.length === 0) return []
  const inventory = (yield* (yield* Records).find("credentials"))?.value.header.credentials ?? []
  const names = new Set(inventory.map(({ name }) => name))
  return all.map(({ at, credential, link, where }): InfraEvent => {
    const isKnown = names.has(credential)
    const more = isKnown || credential === unknown ? [] : ["The host gave it a name that the inventory does not have, and it is not said here"]
    return {
      kind: "leak.detected",
      id: eventId("leak.detected", "host", { at, credential, where, link }),
      subject: isKnown ? credential : unknown,
      facts: { where: [`The scan of the host of the repository saw it in ${quote(where)}`, ...(link === null ? [] : [link]), ...more] }
    }
  })
})
