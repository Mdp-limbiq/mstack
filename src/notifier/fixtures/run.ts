import { Effect, Layer, Stream } from "effect"
import type { AnyProgram } from "../../core/program/contract.ts"
import { runAsProcess } from "../../core/program/shell.ts"
import { ProjectName, Time } from "../../core/schema/ids.ts"
import { MachineStore } from "../../core/services/store.ts"
import { layer as processes } from "../../platform/process.ts"
import hook from "../../programs/hook.ts"
import notifier from "../../programs/notifier.ts"
import wait from "../../programs/wait.ts"
import { layerMachineStore } from "../../../test/support/store.ts"
import { chatFiles } from "../layers.ts"
import { asks } from "./asked.ts"

// One of the three programs as a process, with a store in memory and what the other programs would answer.
//   ANSWERS='{"brief":["…"]}' WAKES='[["facturas","chat-1",7]]' HELD='["notifier"]' node run.ts wait --timeout 1s

const { ANSWERS = "{}", HELD = "[]", WAKES = "[]" } = process.env
const [name, ...args] = process.argv.slice(2)

const others = asks()
for (const [program, outputs] of Object.entries(JSON.parse(ANSWERS) as Record<string, ReadonlyArray<unknown>>)) {
  others.answers[program] = () => Stream.fromIterable(outputs)
}

const at = Time.make("2026-12-23T12:00:00.000Z")
const seeded = Layer.effectDiscard(Effect.gen(function*() {
  yield* (yield* MachineStore).transaction((tx) =>
    Effect.gen(function*() {
      for (const [project, chat, event_seq] of JSON.parse(WAKES) as ReadonlyArray<[string, string, number]>) {
        yield* tx.insert("wake", { project: ProjectName.make(project), chat, event_seq, at, taken_at: null })
      }
      for (const held of JSON.parse(HELD) as ReadonlyArray<string>) {
        yield* tx.insert("lease", { name: held, holder: "another", expires_at: Time.make("2999-01-01T00:00:00.000Z") })
      }
    })
  )
})).pipe(Layer.provideMerge(layerMachineStore))

const program = ({ hook, notifier, wait } as Record<string, unknown>)[name!] as AnyProgram
runAsProcess({ ...program, layer: Layer.mergeAll(others.layer, seeded, chatFiles, processes) as AnyProgram["layer"] }, { args })
