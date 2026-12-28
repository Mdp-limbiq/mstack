import { Context, Effect, Layer } from "effect"
import { join } from "node:path"
import { layerMachineStore } from "../../../../test/support/store.ts"
import { layerSystem } from "../../../platform/layer.ts"
import { Place } from "../../program/place.ts"
import { accounts as someAccounts, providers as someProviders } from "../../records/fixtures/machine.ts"
import { printYaml } from "../../schema/codec.ts"
import type { Accounts, Projects, Providers } from "../../schema/machine/index.ts"
import { Files } from "../../services/platform.ts"

// A computer with its own home, files that are real, and the accounts of the test.

export interface Machine {
  readonly accounts?: Partial<typeof Accounts.Encoded>
  readonly providers?: typeof Providers.Encoded["providers"]
  readonly projects?: typeof Projects.Encoded["projects"]
}

const projects: typeof Projects.Encoded["projects"] = [
  { name: "facturas", path: "/facturas", host: null, controller: null },
  { name: "otro", path: "/otro", host: null, controller: null }
]

export class Home extends Context.Service<Home, { readonly mstackHome: string }>()("test/Home") {}

const place = (mstackHome: string, all: typeof projects) => {
  const known = all.map(({ name, path, host }) => ({ name, path, host: host ?? null, controller: undefined }))
  return Place.of({
    project: Effect.succeed(known[0]!),
    projects: Effect.succeed(known),
    controller: Effect.succeed(undefined),
    folder: mstackHome,
    mstackHome,
    env: {}
  })
}

export const layerMachine = (given: Machine = {}) =>
  Layer.effectContext(Effect.gen(function*() {
    const files = yield* Files
    const mstackHome = join(yield* files.temporaryFolder("mstack home "), ".mstack")
    const all = given.projects ?? projects
    yield* files.write(join(mstackHome, "accounts.yaml"), printYaml({ ...someAccounts, ...given.accounts }))
    yield* files.write(join(mstackHome, "providers.yaml"), printYaml({ ...someProviders, ...(given.providers && { providers: given.providers }) }))
    yield* files.write(join(mstackHome, "projects.yaml"), printYaml({ format: "2.0", projects: all }))
    return Context.make(Home, { mstackHome }).pipe(Context.add(Place, place(mstackHome, all)))
  })).pipe(Layer.orDie, Layer.provideMerge(Layer.merge(layerSystem, layerMachineStore)))
