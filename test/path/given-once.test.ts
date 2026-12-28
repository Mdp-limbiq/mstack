import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { Address } from "../../src/core/schema/address.ts"
import { Uuid } from "../../src/core/schema/ids.ts"
import { Files, Processes } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { gate, makeModelServer, say } from "../support/model-server/index.ts"
import type { ModelRequest } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import type { World } from "../support/world.ts"
import { confirm, ctosOf, first, isGeneralCto, lineThatReads, recordsOf } from "./case.ts"
import { cutFile } from "./cut-dsh.ts"
import type { CutOfDsh } from "./cut-dsh.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"
import { isRole } from "./team.ts"

// A message that was given does not reach a role again as if it were new: the real dsh, that dies or fails at each moment
// between taking it and the end of its turn. Only the model is a script, and what it receives is what is looked at.

const cto = Address.make("general-cto")

const wordOf = (at: number) => `The word number ${at} is apple.`

/** As the bus leaves them, all at once. */
const arrive = (count: number) =>
  Effect.gen(function*() {
    const store = yield* Store
    const all = yield* Effect.forEach(Array.from({ length: count }, (_, at) => at + 1), (at) =>
      Effect.map(store.keepText(wordOf(at)), (kept) => ({ message: Uuid.make(randomUUID()), kept, word: wordOf(at) })))
    yield* store.transaction((tx) =>
      Effect.forEach(all, ({ kept, message }) =>
        tx.insert("inbox", {
          message, address: cto, kind: "reply", subject: "words" as never, from_address: Address.make("controller"), reply_to: null, wakes: "yes",
          state: "waiting", given_to: null, attempts: 0, body_path: kept.path, body_sha256: kept.sha256, at: tx.at
        }), { discard: true }))
    return all
  })

/** How many times a request has the body of a message, and how many times it says that its turn was cut. */
const timesIn = ({ conversation }: ModelRequest, { message, word }: { readonly message: string; readonly word: string }) => {
  const heard = conversation.filter(({ kind }) => kind === "user").map(({ text }) => text)
  return {
    bodies: heard.join("\n").split(word).length - 1,
    marks: heard.filter((text) => text.includes(message) && text.includes("was cut")).length
  }
}

interface Trial {
  /** What happens, one after the other, before the turn that ends. `the model is asked`: dsh is killed while it waits for the answer. */
  readonly cuts: ReadonlyArray<CutOfDsh | "the model is asked">
  readonly messages?: number
  /** Between a death and the next start. */
  readonly meanwhile?: (world: World) => void
  readonly marks: number
}

const tryCuts = ({ cuts, marks, meanwhile, messages = 1 }: Trial) =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary })
    const last = gate()
    const holds = cuts.filter((one) => one === "the model is asked").map(() => gate())
    let asked = 0
    // Each request that is not the last one is held until dsh dies
    const model = yield* makeModelServer({
      sessions: [{ name: "general-cto", match: isGeneralCto, turns: () => say("Read.", { hold: holds[asked++] ?? last }) }]
    })
    yield* Effect.gen(function*() {
      const files = yield* Files
      const processes = yield* Processes
      const its = yield* arrive(messages)
      const start = Effect.suspend(() => startDsh(world, model.url, undefined, { entry: "cut" }))
      let held = 0
      let dsh = undefined as Effect.Success<typeof start> | undefined
      for (const cut of cuts) {
        if (cut !== "the model is asked") yield* files.write(join(world.project, cutFile(cut)), "")
        dsh ??= yield* start
        if (cut.startsWith("fails")) continue
        if (cut === "the model is asked") {
          yield* dsh.unlessItEnds(holds[held++]!.arrived)
          yield* processes.endGroup(dsh, 0)
        }
        yield* dsh.exitCode
        dsh = undefined
        meanwhile?.(world)
      }
      dsh ??= yield* start
      yield* dsh.unlessItEnds(last.arrived)
      const requests = model.requestsOf("general-cto")
      // None is lost, and none is there twice
      expect(its.map((one) => timesIn(requests.at(-1)!, one))).toEqual(its.map(() => ({ bodies: 1, marks })))
      yield* last.open
      const store = yield* Store
      yield* dsh.unlessItEnds(store.waitFor(Effect.gen(function*() {
        const rows = yield* store.rows("inbox", { message: { in: its.map(({ message }) => message) }, state: "done" })
        return rows.length === its.length && (yield* store.row("session", { address: cto, state: "idle" })) !== undefined ? true : undefined
      })))
      // Nor in a turn that dsh began by itself after that one
      const all = model.requestsOf("general-cto")
      expect(all.flatMap((request) => its.map((one) => timesIn(request, one).bodies)).filter((times) => times !== 1)).toEqual([])
      expect(all).toHaveLength(holds.length + 1)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem))

/** dsh no longer has the conversation. */
const forgetConversations = (world: World) => rmSync(join(world.project, ".mstack", "host", "sessions"), { recursive: true })

const trials: Readonly<Record<string, Trial>> = {
  "dsh is killed while a model is asked": { cuts: ["the model is asked"], marks: 1 },
  "dsh is killed twice in a row while a model is asked": { cuts: ["the model is asked", "the model is asked"], marks: 2 },
  "dsh is killed after `inbox` says `given`, and before it saved the text": { cuts: ["dies before it is saved"], marks: 1 },
  // It never reached a model, and dsh has it: nothing is said about it
  "dsh is killed after it took the message, and before the step": { cuts: ["dies before the step"], marks: 0 },
  "dsh is killed in the step, before the message is in the conversation": { cuts: ["dies in the step"], marks: 1 },
  "what comes before the step fails": { cuts: ["fails before the step"], marks: 0 },
  "what the step prepares fails": { cuts: ["fails in the step"], marks: 1 },
  "three messages in a turn that was cut before its step": { cuts: ["dies before the step"], messages: 3, marks: 0 },
  "three messages in a turn whose preparation failed": { cuts: ["fails before the step"], messages: 3, marks: 0 },
  "three messages in a turn that was cut while a model was asked": { cuts: ["the model is asked"], messages: 3, marks: 1 },
  "a cut before the step and then another one while a model is asked": { cuts: ["dies before the step", "the model is asked"], messages: 2, marks: 1 },
  "the conversation is lost, and a new session takes its place": { cuts: ["the model is asked"], meanwhile: forgetConversations, marks: 1 }
}

for (const [what, trial] of Object.entries(trials)) it.live(`each message is once in what the model receives: ${what}`, () => tryCuts(trial), 120_000)

it.live("what passed up to the line CTO is not new again when dsh is killed while it reads it", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary, records: recordsOf(first) })
    const reading = gate()
    const again = gate()
    const escalatedIn = (request: ModelRequest) =>
      request.conversation.flatMap(({ kind, text }) => kind === "user" ? [...text.matchAll(/^duty\.escalated from \S+, about \S+, id (\S+):$/gm)].map(([, id]) => id!) : [])
    let held = 0
    const script = lineThatReads([first])
    const model = yield* makeModelServer({
      sessions: [
        ...ctosOf([first], {
          line: (request) => escalatedIn(request).length === 0 || held === 2 ? script(request) : say("Nobody hears this", { hold: [reading, again][held++]! })
        }),
        // It says that it is done, and hands nothing over
        { name: "writer", match: isRole("writer"), turns: () => say("It is done.") }
      ]
    })
    yield* Effect.gen(function*() {
      const processes = yield* Processes
      const one = yield* startDsh(world, model.url)
      yield* confirm(world, first)
      yield* one.unlessItEnds(reading.arrived)
      yield* processes.endGroup(one, 0)
      yield* one.exitCode
      const two = yield* startDsh(world, model.url)
      yield* two.unlessItEnds(again.arrived)
      const last = model.requestsOf("line-cto/web").at(-1)!
      const [message, ...others] = escalatedIn(last)
      expect(others).toEqual([])
      expect(last.conversation.filter(({ kind, text }) => kind === "user" && text.includes(message!) && text.includes("was cut"))).toHaveLength(1)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 240_000)
