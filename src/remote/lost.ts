import { Clock, Effect, Schema } from "effect"
import { join } from "node:path"
import { Place } from "../core/program/place.ts"
import { Time } from "../core/schema/ids.ts"
import { Files } from "../core/services/platform.ts"
import { remoteFolder } from "./folder.ts"

// Since when there is no connection with the server of a project. The first program that finds it out writes it, and the
// first one that hears of the server again takes it out.

const Lost = Schema.fromJsonString(Schema.Struct({ since: Time }))
const pathOf = Effect.fnUntraced(function*(project: string) {
  return join(remoteFolder((yield* Place).mstackHome, project), "without-connection.json")
})

export const timeOf = (millis: number) => Time.make(new Date(millis).toISOString())
export const now = Effect.map(Clock.currentTimeMillis, timeOf)

export const lostSince = Effect.fnUntraced(function*(project: string) {
  const text = yield* (yield* Files).readIfThere(yield* pathOf(project))
  return text === undefined ? undefined : (yield* Schema.decodeEffect(Lost)(text)).since
}, Effect.orElseSucceed(() => undefined))

/** `heard`: when the server was last heard, by whoever was listening. It is before what the others find out by asking. */
export const connectionLost = Effect.fnUntraced(function*(project: string, heard: Time | undefined) {
  const before = yield* lostSince(project)
  if (before !== undefined && (heard === undefined || before <= heard)) return
  const files = yield* Files
  const path = yield* pathOf(project)
  const text = `${yield* Effect.orDie(Schema.encodeEffect(Lost)({ since: heard ?? (yield* now) }))}\n`
  // Of two that find it out at once, the first one stays
  yield* before === undefined ? files.create(path, text) : files.write(path, text)
}, (work) => Effect.ignore(work))

export const connectionBack = Effect.fnUntraced(function*(project: string) {
  yield* (yield* Files).remove(yield* pathOf(project))
}, (work) => Effect.ignore(work))
