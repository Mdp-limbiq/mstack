import { Effect, Layer, Redacted } from "effect"
import { join } from "node:path"
import { makeWorld } from "../../../../test/support/world.ts"
import type { WorldOptions } from "../../../../test/support/world.ts"
import { layerCredentials } from "../../../dsh/accounts/store.ts"
import { layerSystem } from "../../../platform/layer.ts"
import { Place } from "../../program/place.ts"
import type { Project } from "../../program/place.ts"
import { readOpened } from "../../records/machine-files.ts"
import { accounts as someAccounts } from "../../records/fixtures/machine.ts"
import { printYaml } from "../../schema/codec.ts"
import { layerMachineStore, layerStores } from "../../state/index.ts"
import { Credentials } from "../../services/accounts.ts"
import { Files } from "../../services/platform.ts"
import { layerAccounts } from "../service.ts"
import { thatIsRead } from "./team.ts"
import type { Machine } from "./computer.ts"

// One computer with two projects, each with its real git, records and store: a change of account crosses all of them.

/** Who can work: a sign-in for each plan, and a file for each key. */
const signIn = Effect.gen(function*() {
  const { accounts: { accounts } } = yield* readOpened
  const credentials = yield* Credentials
  yield* Effect.forEach(accounts, (one) => credentials.keep(one, { secret: Redacted.make(`secret-of-${one.id}`), renew_at: null }), { discard: true })
})

export const makeProjects = Effect.fnUntraced(function*(machine: Machine = {}, options: WorldOptions = {}) {
  const files = yield* Files
  const one = yield* makeWorld(options)
  const two = yield* makeWorld(options)
  const { mstackHome } = one
  const known = (host: string | null = null): ReadonlyArray<Project> => [
    { name: "facturas", path: one.project, host: null, controller: undefined },
    { name: "otro", path: two.project, host, controller: undefined }
  ]
  const write = (name: string, value: object) => files.write(join(mstackHome, name), printYaml(value))
  const projects = known(machine.projects?.find(({ name }) => name === "otro")?.host ?? null)
  yield* write("projects.yaml", { format: "2.0", projects: projects.map((its) => ({ ...its, controller: null })) })
  yield* write("providers.yaml", { format: "2.0", providers: machine.providers ?? thatIsRead })
  yield* write("accounts.yaml", { ...someAccounts, ...machine.accounts })

  const from = (at: 0 | 1) =>
    Layer.mergeAll(layerAccounts, layerStores).pipe(
      Layer.provideMerge(layerCredentials),
      Layer.provideMerge(layerMachineStore),
      Layer.provideMerge(Layer.merge(
        layerSystem,
        Layer.succeed(Place, {
          project: Effect.succeed(projects[at]!),
          projects: Effect.succeed(projects),
          controller: Effect.succeed(undefined),
          folder: projects[at]!.path,
          mstackHome,
          env: {}
        })
      ))
    )
  yield* Effect.provide(signIn, from(0))
  return { one, two, projects, mstackHome, layer: from(0), layerOfOther: from(1) }
})
