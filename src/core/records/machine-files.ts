import { Effect, Result } from "effect"
import type { Schema } from "effect"
import { join } from "node:path"
import { withPrices } from "../accounts/prices.ts"
import { assetPath } from "../program/assets.ts"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { readYamlFile, yamlFiles } from "../schema/machine/index.ts"
import type { Accounts, Projects, Provider, YamlFile } from "../schema/machine/index.ts"
import { Files } from "../services/platform.ts"

// The files of the computer that a project is held to: which accounts are open, and what their providers allow.

/** Of whoever reads `accounts.yaml` or `projects.yaml` to write it again. Who needs both takes the one of `accounts.yaml` first. */
export const machineLock = (mstackHome: string, file: { readonly name: string }) => join(mstackHome, `${file.name}.lock`)

/** Undefined when it is not there. One that cannot be read is of nobody who called, so it is not a refusal. */
export const readMachineFile = Effect.fnUntraced(function*<S extends Schema.Codec<unknown, unknown>>(path: string, file: YamlFile<S>) {
  const text = yield* (yield* Files).readIfThere(path)
  if (text === undefined) return undefined
  const read: Result.Result<S["Type"], { readonly message: string }> = readYamlFile(file, text)
  return Result.isSuccess(read) ? read.success : yield* new Unavailable({ needs: path, says: read.failure.message })
})

export const noAccounts: Accounts = { format: "2.0", accounts: [], pools: {} }
const noProjects: Projects = { format: "2.0", projects: [] }

/** What the owner opened in this computer, and for whom. */
export interface Opened {
  readonly accounts: Accounts
  readonly projects: Projects
  readonly providers: ReadonlyArray<Provider>
}

const shipped = Effect.sync(() => {
  try {
    return assetPath(yamlFiles.providers.name)
  } catch {
    // Then no provider is known, and whoever needs one says which
    return undefined
  }
})

export const readOpened = Effect.gen(function*() {
  const { mstackHome } = yield* Place
  const own = yield* readMachineFile(join(mstackHome, yamlFiles.providers.name), yamlFiles.providers)
  const path = yield* shipped
  const ours = path === undefined ? undefined : yield* readMachineFile(path, yamlFiles.providers)
  return {
    accounts: (yield* readMachineFile(join(mstackHome, yamlFiles.accounts.name), yamlFiles.accounts)) ?? noAccounts,
    projects: (yield* readMachineFile(join(mstackHome, yamlFiles.projects.name), yamlFiles.projects)) ?? noProjects,
    // The computer adds the ones that are not in mstack, and changes none
    providers: yield* Effect.forEach([...ours?.providers ?? [], ...own?.providers ?? []], withPrices)
  } satisfies Opened
})
