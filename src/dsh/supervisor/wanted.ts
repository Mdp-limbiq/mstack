import { Effect } from "effect"
import { join } from "node:path"
import { Place } from "../../core/program/place.ts"
import { Files } from "../../core/services/platform.ts"
import { Store } from "../../core/services/store.ts"
import type { Mode } from "./at-work.ts"

// What `supervise --stop` and `--pause` ask, and what the plugin answers: two small files of `.mstack/host/`, that stay when
// the computer starts again. So a project that was paused does not start to work by itself.

export const hostFolder = (project: string) => join(project, ".mstack", "host")

const modes: ReadonlySet<string> = new Set<Mode>(["run", "pause", "stop"])
/** With no file, or with one that says something else, it works. */
export const modeIn = (text: string | undefined): Mode => {
  const mode = text?.trim() ?? ""
  return modes.has(mode) ? mode as Mode : "run"
}
export const textOf = (mode: Mode) => `${mode}\n`

/** Of any project of the computer, with no store to open. `mstack setup` asks here too. */
export const wantedPath = (project: string) => join(hostFolder(project), "wanted")
export const readWanted = (project: string) => Effect.flatMap(Files, (files) => files.readIfThere(wantedPath(project)))
export const writeWanted = (project: string, mode: Mode) => Effect.flatMap(Files, (files) => files.write(wantedPath(project), textOf(mode)))

const here = Effect.flatMap(Place, ({ project }) => Effect.map(project, ({ path }) => path))
const nowPath = Effect.map(here, (project) => join(hostFolder(project), "now"))

export const modeWanted = Effect.map(Effect.flatMap(here, readWanted), modeIn)
export const wantMode = (mode: Mode) => Effect.flatMap(here, (project) => writeWanted(project, mode))
/** The pause of a `retire`. It is read like any other, and the space says that no person asked for it: one that was killed left it. */
export const pauseOfRetire = "pause \n"
export const isPauseOfRetire = Effect.map(Effect.flatMap(here, readWanted), (text) => text === pauseOfRetire)
export const writePauseOfRetire = (project: string) => Effect.flatMap(Files, (files) => files.write(wantedPath(project), pauseOfRetire))
export const wantPauseOfRetire = Effect.flatMap(here, writePauseOfRetire)
/** `pause` and `stop`: nobody works, and what they did is saved. */
export const modeNow = Effect.flatMap(Files, (files) => Effect.map(Effect.flatMap(nowPath, files.readIfThere), modeIn))
export const tellMode = Effect.fnUntraced(function*(mode: Mode) {
  yield* (yield* Files).write(yield* nowPath, textOf(mode))
})

/** Leaves when a pause began and when it ended, for the figures. Asked again with the same, it writes nothing. */
export const noteMode = Effect.fnUntraced(function*(mode: Mode) {
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      const last = yield* tx.row("event", { kind: { in: ["service.paused", "service.resumed"] } }, { order: ["-seq"] })
      if ((last?.kind === "service.paused") === (mode !== "run")) return
      yield* tx.event({ actor: "supervisor", kind: mode === "run" ? "service.resumed" : "service.paused", subject: "supervisor", data: { name: "supervisor" } })
    })
  )
})
