import { Effect, Schema } from "effect"
import { TimeZone } from "../../core/schema/ids.ts"
import type { Reads } from "./reads.ts"

const isZone = Schema.is(TimeZone)

/** Looked at each time: a program that runs for weeks sees it change. Debian writes it in a file too, when the first is no link. */
export const timeZone = Effect.fnUntraced(function*(reads: Reads) {
  const given = process.env["TZ"]?.replace(/^:/, "")
  if (isZone(given)) return given
  const link = (yield* reads.link("/etc/localtime"))?.split("/zoneinfo/")[1]
  if (isZone(link)) return link
  const file = (yield* reads.text("/etc/timezone"))?.trim()
  return isZone(file) ? file : Intl.DateTimeFormat().resolvedOptions().timeZone
})
