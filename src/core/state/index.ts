import { Effect, Layer } from "effect"
import { join } from "node:path"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { machineTables, projectTables } from "../schema/tables/index.ts"
import { Files } from "../services/platform.ts"
import { MachineStore, Store, Stores } from "../services/store.ts"
import type { ProjectStore } from "../services/store.ts"
import { layer as layerGit } from "../../platform/git.ts"
import { readMstackYaml } from "../records/product.ts"
import { defaults, settingsOf } from "../settings.ts"
import { openStore, outsideTransaction } from "./open.ts"
import { projectWrites } from "./project-writes.ts"
import { mailboxReads } from "./rows.ts"
import { textsIn } from "./texts.ts"
import { machineVersions, projectVersions } from "./versions.ts"

// The two stores, and the only code with SQL.

/** The folder of what runs, waits or is in flight in a project. */
export const stateFolder = (projectFolder: string) => join(projectFolder, ".mstack", "state")

/** Makes `.mstack/state` if it is not there, but only in a project: a folder that is not one would look like one after it. */
const openProject = Effect.fnUntraced(function*(folder: string) {
  yield* outsideTransaction(folder)
  const files = yield* Files
  const state = stateFolder(folder)
  const path = join(state, "state.db")
  yield* Effect.gen(function*() {
    if ((yield* files.info(state)) !== undefined) return
    if ((yield* files.info(join(folder, "mstack.yaml"))) === undefined) {
      return yield* new Unavailable({ needs: folder, says: "it is not a project of mstack: it has no `mstack.yaml`. `mstack init` makes it one" })
    }
    yield* files.makeFolder(state, 0o700)
  }).pipe(Effect.catchTag("FileFailed", (error) => Effect.fail(new Unavailable({ needs: state, says: error.why }))))

  const callDays = Effect.gen(function*() {
    if ((yield* files.info(join(folder, ".git"))) === undefined) return defaults.kept.call_days
    return settingsOf(yield* readMstackYaml(folder).pipe(Effect.provide(layerGit))).kept.call_days
  })
  const { common, encodeAll, outside, sql, transactionWith } = yield* openStore({ path, tables: projectTables, versions: projectVersions, callDays })
  const { keepText, leave, readKept, readText, writeAllLeft, writeLeft } = yield* textsIn({ state, path, sql, outside })
  yield* writeAllLeft
  const store: ProjectStore = {
    ...common,
    ...mailboxReads(sql, path),
    keepText,
    readText,
    transaction: (body) =>
      Effect.suspend(() => {
        const left = new Set<string>()
        const leaveText = (text: string) => Effect.tap(leave(text), () => Effect.sync(() => left.add(text)))
        return Effect.tap(transactionWith(projectWrites({ path, sql, encodeAll, leaveText, readText: readKept }))(body), () => writeLeft(left))
      })
  }
  return store
})

/** The one of the project of this call. It does not open the one of a project that runs on a server. */
export const layerStore = Layer.effect(Store, Effect.gen(function*() {
  const project = yield* (yield* Place).project
  if (project.host !== null) {
    return yield* new Unavailable({ needs: project.host, says: `the store of ${project.name} is on that server` })
  }
  return yield* openProject(project.path)
}))

export const layerStores = Layer.effect(Stores, Effect.map(Files, (files) => ({
  open: (folder: string) => Effect.provideService(openProject(folder), Files, files)
})))

/** The one of this computer. The first program that needs it makes it. */
export const layerMachineStore = Layer.effect(MachineStore, Effect.gen(function*() {
  const { mstackHome } = yield* Place
  const files = yield* Files
  yield* files.makeFolder(mstackHome, 0o700).pipe(
    Effect.mapError((error) => new Unavailable({ needs: mstackHome, says: error.why }))
  )
  const { common, transaction } = yield* openStore({
    path: join(mstackHome, "machine.db"),
    tables: machineTables,
    versions: machineVersions
  })
  return { ...common, transaction }
}))
