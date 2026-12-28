import { Deferred, Effect, Layer, Schedule } from "effect"
import { readFileSync } from "node:fs"
import { basename } from "node:path"
import { createInterface } from "node:readline"
import { layerPlatform } from "../../../../test/support/platform.ts"
import type { ComputerNow } from "../../../../test/support/platform.ts"
import { layerRecords } from "../../../../test/support/records.ts"
import { defaultMstackYaml } from "../../../../test/support/world.ts"
import { layerSystem } from "../../../platform/layer.ts"
import type { PriorityClass } from "../../schema/duties.ts"
import { Admission } from "../../services/admission.ts"
import { Platform } from "../../services/platform.ts"
import { Store } from "../../services/store.ts"
import { layerMachineStore, layerStore } from "../../state/index.ts"
import { layerAdmissionOver } from "../index.ts"
import { checks, product, turn } from "./office.ts"
import { placeIn } from "./real.ts"

// The process of one project, with the real stores: project.ts <folder> <mstackHome> <numbers of the computer>
// It asks for the places of its arguments, says in a line when it gets each one, and holds it until it reads `end <name>`.
// `took-3500` is no place: twenty of its runs took that memory.

const [folder = "", mstackHome = "", numbers = "", ...words] = process.argv.slice(2)
const [peaks, asks] = [words.filter((word) => word.startsWith("took-")), words.filter((word) => !word.startsWith("took-"))]
const say = (what: string, name: string, more: object = {}) => process.stdout.write(`${JSON.stringify({ what, project: basename(folder), name, ...more })}\n`)

const ends = new Map(asks.map((name) => [name, Deferred.makeUnsafe<void>()]))
createInterface({ input: process.stdin }).on("line", (line) => {
  const end = ends.get(line.replace("end ", ""))
  if (end !== undefined) Effect.runSync(Deferred.succeed(end, undefined))
})

const now = Effect.sync(() => JSON.parse(readFileSync(numbers, "utf8")) as Pick<ComputerNow, "load" | "memory">)
const computer = Layer.effect(Platform, Effect.map(Platform, (its) => ({
  ...its,
  memory: Effect.map(now, ({ memory }) => memory),
  load: Effect.map(now, ({ load }) => load)
}))).pipe(Layer.provide(layerPlatform({ home: "/home" })))

const measured = Effect.gen(function*() {
  const store = yield* Store
  for (const word of peaks) {
    const peak_mib = Number(word.split("-")[1])
    yield* store.transaction((tx) => Effect.forEach(Array.from({ length: 20 }), () => tx.event({ actor: "check", kind: "check.measured", subject: "its own", data: { peak_mib } }), { discard: true }))
  }
})

/** `check-1`, `serve-1`, or `turn-4`, that is of class 4. */
const hold = (name: string) =>
  Effect.scoped(Effect.gen(function*() {
    const admission = yield* Admission
    const [kind, its] = name.split("-")
    const { port_base } = yield* kind === "check"
      ? admission.wait(checks())
      : kind === "serve"
      ? admission.wait(product)
      // As the supervisor, that asks again each time that it looks
      : admission.take(turn(Number(its) as PriorityClass)).pipe(
        Effect.retry({ while: ({ _tag }) => _tag === "NotYet", schedule: Schedule.spaced("300 millis") }))
    say("began", name, { port_base })
    yield* Deferred.await(ends.get(name)!)
  })).pipe(Effect.andThen(Effect.sync(() => say("ended", name))))

await Effect.runPromise(
  Effect.andThen(measured, Effect.forEach(asks, hold, { concurrency: "unbounded", discard: true })).pipe(
    Effect.provide(layerAdmissionOver.pipe(
      Layer.provideMerge(Layer.mergeAll(layerStore, layerMachineStore, layerRecords({ files: {}, mstackYaml: defaultMstackYaml }))),
      Layer.provideMerge(Layer.mergeAll(placeIn(folder, mstackHome), computer, layerSystem))
    ))
  )
)
process.exit(0)
