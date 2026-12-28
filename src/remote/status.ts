import { Effect, Schema } from "effect"
import { join } from "node:path"
import { localDay, localHour, localTime } from "../core/owner/local-time.ts"
import { status } from "../core/program/contracts/status.ts"
import { Place } from "../core/program/place.ts"
import { Time } from "../core/schema/ids.ts"
import { Files, Platform } from "../core/services/platform.ts"
import { remoteFolder } from "./folder.ts"
import { lostSince, now } from "./lost.ts"
import { keptFor } from "./pending.ts"

// The last `mstack status` that a server gave, for when it does not answer.

type Line = (typeof status.forms.only.output)["Type"]
const Last = Schema.fromJsonString(Schema.Struct({ at: Time, lines: Schema.Array(status.forms.only.output) }))
const pathOf = Effect.fnUntraced(function*(project: string) {
  return join(remoteFolder((yield* Place).mstackHome, project), "last-status.json")
})

/** That it cannot be kept is no reason to not say it. */
export const keepStatus = Effect.fnUntraced(function*(project: string, lines: ReadonlyArray<Line>) {
  const text = yield* Schema.encodeEffect(Last)({ at: yield* now, lines })
  yield* (yield* Files).write(yield* pathOf(project), `${text}\n`)
}, (work) => Effect.ignore(work))

const lastStatus = Effect.fnUntraced(function*(project: string) {
  const text = yield* (yield* Files).readIfThere(yield* pathOf(project))
  return text === undefined ? undefined : yield* Schema.decodeEffect(Last)(text)
}, (work) => Effect.orElseSucceed(work, () => undefined))

/** The hour as the owner reads it, and the day when it is another one. */
const said = (time: Time, today: Time, zone: string) =>
  localDay(time, zone) === localDay(today, zone) ? localHour(time, zone) : localTime(time, zone)

const table = (lines: ReadonlyArray<Line>) => lines.length === 0 ? "Nothing moved and nothing waited." : lines.map(({ text }) => text).join("\n")

/**
 * What `mstack status` answers with no connection. `about`: only what has that name. `knows`: whether there was a state to
 * show.
 */
export const statusWithout = Effect.fnUntraced(function*(project: string, about: string | undefined, isJson: boolean) {
  const zone = yield* (yield* Platform).timeZone
  const today = yield* now
  const since = (yield* lostSince(project)) ?? today
  const last = yield* lastStatus(project)
  const waits = (yield* Effect.orElseSucceed(keptFor(project), () => [])).length
  const lines = (last?.lines ?? []).filter(({ owes, subject, text }) => about === undefined || subject === about || owes === about || text.includes(about))
  const knows = last !== undefined && (about === undefined || lines.length > 0)
  if (isJson) {
    const first = { without_connection_since: since, as_of: last?.at ?? null, kept: waits }
    return { knows, text: [first, ...lines].map((one) => `${JSON.stringify(one)}\n`).join("") }
  }
  return {
    knows,
    text: [
      `without connection since ${said(since, today, zone)}`,
      ...(waits === 0 ? [] : [`${waits} ${waits === 1 ? "command is" : "commands are"} kept, not sent yet`]),
      last === undefined
        ? "No state was known before that."
        : knows
        ? `OLD, as it was at ${said(last.at, today, zone)}:\n${table(lines)}`
        : `Nothing had the name ${about} at ${said(last.at, today, zone)}.`,
      ""
    ].join("\n")
  }
})
