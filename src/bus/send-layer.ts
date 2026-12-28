import { Effect, Layer } from "effect"
import type { ProgramError } from "../core/program/contract.ts"
import type { Place } from "../core/program/place.ts"
import { Unavailable } from "../core/schema/errors.ts"
import type { Files, Git, Locks, Processes } from "../core/services/platform.ts"
import type { Records } from "../core/services/records.ts"
import type { Stages } from "../core/services/stages.ts"
import type { Store } from "../core/services/store.ts"
import type { Tree } from "../core/services/tree.ts"
import { importModule } from "../modules.ts"
import { layerSystem } from "../platform/layer.ts"

// What `send` needs in a shell. Inside dsh the host gives its own.

/** The file and the name of what each piece gives. The compiler does not see them, so `send-layer.test.ts` looks for each. */
export const pieces = {
  store: ["core/state/index", "layerStore"],
  records: ["core/records/index", "layerRecords"],
  tree: ["core/tree/index", "layerTree"],
  stages: ["core/stages/index", "layerStages"]
} as const

type System = Processes | Git | Files | Locks

/** `find` is another one only in the tests, that give their own pieces. */
export const sendLayer = (
  find: (path: string) => Promise<object> | undefined = importModule
): Layer.Layer<System | Store | Records | Stages, ProgramError, Place> => {
  const piece = <Gives, Needs = never>(name: keyof typeof pieces): Layer.Layer<Gives, ProgramError, System | Place | Needs> =>
    Layer.unwrap(Effect.gen(function*() {
      const [path, its] = pieces[name]
      const module = find(path)
      if (module === undefined) return yield* new Unavailable({ needs: `src/${path}.ts`, says: "this build of mstack does not have it" })
      const layer = ((yield* Effect.promise(() => module)) as Readonly<Record<string, unknown>>)[its]
      if (layer === undefined) return yield* new Unavailable({ needs: `\`${its}\` of src/${path}.ts`, says: "nothing there has that name" })
      return layer as Layer.Layer<Gives, ProgramError, System | Place | Needs>
    }))
  const kept = Layer.merge(piece<Store>("store"), piece<Records>("records"))
  return piece<Stages, Store | Records | Tree>("stages").pipe(
    Layer.provide(piece<Tree, Store | Records>("tree")),
    Layer.provideMerge(kept),
    Layer.provideMerge(layerSystem)
  )
}
