import { Context, Effect, Exit, Layer, Scope } from "effect"
import { Computer, layerPlatform } from "../../../../test/support/platform.ts"
import type { ComputerNow } from "../../../../test/support/platform.ts"
import type { RecordsOptions } from "../../../../test/support/records.ts"
import { layerRecords } from "../../../../test/support/records.ts"
import { layerMachineStore, layerStore } from "../../../../test/support/store.ts"
import { defaultProject } from "../../../../test/support/world.ts"
import { Place } from "../../program/place.ts"
import { printYaml } from "../../schema/codec.ts"
import type { PriorityClass } from "../../schema/duties.ts"
import { AccountId } from "../../schema/ids.ts"
import { Admission } from "../../services/admission.ts"
import { Platform, Processes } from "../../services/platform.ts"
import type { ProcessId } from "../../services/platform.ts"
import { MachineStore, Store } from "../../services/store.ts"
import { layerAdmissionOver } from "../index.ts"

// One computer with several projects, each with its own store and its own process, in the memory of the test.

export const gibibyte = 1024 ** 3
export const main = AccountId.make("main")
export const turn = (its: PriorityClass = 6, account = main) => ({ purpose: "session", account, class: its }) as const
export const checks = (its: PriorityClass = 5) => ({ purpose: "check", class: its }) as const
export const product = { purpose: "serve", class: 3 } as const

export interface TeamOptions {
  readonly mstackYaml?: NonNullable<RecordsOptions["mstackYaml"]>
  readonly openChanges?: "none" | number
}

type Needs = MachineStore | Store | Place

export interface Team {
  readonly me: ProcessId
  readonly store: Store["Service"]
  readonly take: Admission["Service"]["take"]
  readonly wait: Admission["Service"]["wait"]
  readonly admission: Admission["Service"]
  /** What the supervisor of this project runs. */
  readonly run: <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, Exclude<R, Needs>>
}

/** The programs of the computer that ended. */
const ended = new Set<string>()

export class Office extends Context.Service<Office, {
  readonly team: (name: string, options?: TeamOptions) => Effect.Effect<Team, never, Scope.Scope>
  readonly set: (values: Partial<ComputerNow>) => Effect.Effect<void>
  /** Its process is no longer there. Nothing of it runs after this. */
  readonly dies: (team: Team) => Effect.Effect<void>
}>()("test/Office") {}

const make = Effect.gen(function*() {
  const machine = yield* MachineStore
  const platform = yield* Platform
  const computer = yield* Computer
  let pids = 100
  return Office.of({
    set: computer.set,
    dies: ({ me }) => Effect.sync(() => void ended.add(me.startedAt)),
    team: Effect.fnUntraced(function*(name, { openChanges = "none", mstackYaml = {} } = {}) {
      pids += 1
      const me: ProcessId = { pid: pids, startedAt: `${name} ${Math.random()}` }
      const place = Layer.mock(Place)({ folder: "/a", mstackHome: "/b", env: {}, project: Effect.succeed({ name, path: "/a" } as never) })
      const ground = Layer.mergeAll(
        Layer.succeed(MachineStore, machine),
        Layer.succeed(Platform, platform),
        layerStore,
        place,
        layerRecords({
          mstackYaml,
          files: { "project.yaml": printYaml({ ...defaultProject, limits: { open_changes: openChanges } }) }
        }),
        Layer.mock(Processes)({
          identify: () => Effect.succeed({ ...me, group: me.pid, command: "dsh" }),
          isAlive: ({ startedAt }) => Effect.sync(() => !ended.has(startedAt))
        })
      )
      const context = yield* Layer.build(layerAdmissionOver.pipe(Layer.provideMerge(ground))).pipe(Effect.orDie)
      const admission = Context.get(context, Admission)
      return {
        me,
        store: Context.get(context, Store),
        admission,
        take: admission.take,
        wait: admission.wait,
        run: (work) => Effect.provideContext(work, context as Context.Context<Needs>)
      } satisfies Team
    })
  })
})

/** A computer of 48 GB and 18 cores, that is at rest. */
export const layerOffice = (values: Partial<ComputerNow> = {}) =>
  Layer.effect(Office, make).pipe(
    Layer.provideMerge(layerMachineStore),
    Layer.provideMerge(layerPlatform({ home: "/home", load: { cores: 18, lastMinute: 1 }, ...values }))
  )

/** How many sessions the account takes at once. */
export const takes = (places: number, account = main) =>
  Effect.flatMap(MachineStore, (machine) =>
    machine.transaction((tx) =>
      tx.put("account_state", { account, state: "open", places, resets_at: null, next_try_at: null, seen_at: null, ask_at: null })))

/** Twenty of its runs, or of its products, took this much. */
export const took = ({ store }: Team, kind: "check.measured" | "serve.ended", peak_mib: number) =>
  store.transaction((tx) =>
    Effect.forEach(Array.from({ length: 20 }), () => tx.event({ actor: "check", kind, subject: "its own", data: { change: "dates", side: "change", seconds: 60, peak_mib } }), { discard: true }))

/** A place that the test gives back when it wants. */
export const holding = <A, E, R>(work: Effect.Effect<A, E, R | Scope.Scope>) =>
  Effect.gen(function*() {
    const scope = yield* Scope.make()
    yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void))
    return { given: yield* Scope.provide(work, scope), back: Scope.close(scope, Exit.void) }
  })
