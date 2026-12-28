import { Effect, Result, Schedule, Schema } from "effect"
import { basename, join } from "node:path"
import { ControllerFile, Place } from "../program/place.ts"
import { decodeWith, parseYaml } from "../schema/codec.ts"
import { Unavailable } from "../schema/errors.ts"
import { ProjectName } from "../schema/ids.ts"
import { Projects } from "../schema/machine/machine.ts"
import type { ProjectEntry } from "../schema/machine/machine.ts"
import { Files, Locks } from "../services/platform.ts"
import { slugOf } from "./titles.ts"

// `~/.mstack/projects.yaml` and the `controller.yaml` of each folder, for who registers a chat.

export const sameFolder = Effect.fnUntraced(function*(a: string, b: string) {
  const files = yield* Files
  return (yield* files.real(a).pipe(Effect.catchTag("FileFailed", () => Effect.succeed(a)))) === b
})

/** Whoever reads it has to know how to go on: this program is what would write the file again. */
const unreadable = (path: string, why: string) =>
  new Unavailable({ needs: path, says: `${why}. Correct that file, or remove it if it is empty, and repeat this` })

export const readProjects = Effect.fnUntraced(function*(path: string) {
  const text = yield* (yield* Files).readIfThere(path)
  if (text === undefined) return { format: "2.0", projects: [] } satisfies Projects
  return yield* Effect.fromResult(Result.flatMap(parseYaml(text), decodeWith(Projects, "projects-yaml"))).pipe(
    Effect.mapError((error) => unreadable(path, error.says))
  )
})

export const freeName = (path: string, taken: ReadonlyArray<ProjectEntry>): ProjectName => {
  const base = slugOf(basename(path)) || "project"
  for (let count = 1;; count += 1) {
    const name = count === 1 ? base : `${base}-${count}`
    if (!taken.some((one) => one.name === name)) return ProjectName.make(name)
  }
}

/** The `controller.yaml` of a folder, read as every program reads it to know which chat is registered. */
export const readController = Effect.fnUntraced(function*(folder: string) {
  const path = join(folder, "controller.yaml")
  const text = yield* (yield* Files).readIfThere(path)
  if (text === undefined) return undefined
  const file = yield* Effect.fromResult(parseYaml(text)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ControllerFile)),
    Effect.mapError((error) => unreadable(path, error._tag === "Refused" ? error.says : error.message))
  )
  return { path, text, file }
})

/**
 * Two chats that register at once would lose a row, or stay registered both. `<file>.lock` is the one that `init` holds
 * too while it writes `projects.yaml`.
 */
export const alone = Effect.gen(function*() {
  const { mstackHome } = yield* Place
  yield* (yield* Files).makeFolder(mstackHome, 0o700)
  yield* (yield* Locks).tryHold(join(mstackHome, "projects.yaml.lock")).pipe(
    Effect.retry({ while: (error) => error._tag === "Locked", schedule: Schedule.spaced("50 millis"), times: 100 }),
    Effect.catchTag("Locked", ({ path }) =>
      Effect.fail(
        new Unavailable({
          needs: path,
          says: "another `mstack controller here` or `mstack init` has been writing there for more than 5 seconds. Nothing was changed. Repeat this when it ends"
        })
      ))
  )
})
