import { Effect } from "effect"
import { Records } from "../../core/services/records.ts"
import { OwnerText } from "../../core/services/owner-text.ts"
import { ownerText } from "../../owner-text/index.ts"
import { localTime } from "../../core/owner/local-time.ts"
import type { Time } from "../../core/schema/ids.ts"

/** The sentences for the owner, in the language of the project. */
export const textsForOwner = Effect.gen(function*() {
  const { owner_language } = (yield* (yield* Records).get("project")).value.header
  return yield* Effect.provide(
    Effect.gen(function*() {
      const { group } = yield* OwnerText
      const { duty, productAsked } = yield* group("board")
      return { ...yield* group("supervisor"), duty, productAsked, roles: (yield* group("progress")).roles }
    }),
    ownerText(owner_language)
  )
})

export const hourOfOwner = (time: Time) => localTime(time, Intl.DateTimeFormat().resolvedOptions().timeZone)
