import { Duration, Effect } from "effect"
import { wait } from "../core/program/contracts/wait.ts"
import { program } from "../core/program/contract.ts"
import { findPlace } from "../core/program/find-place.ts"
import { Place } from "../core/program/place.ts"
import { Refused, TimedOut } from "../core/schema/errors.ts"
import { store } from "../notifier/layers.ts"
import { replacedLine, wakeLine } from "../notifier/lines.ts"
import { waitForWake } from "../notifier/wait.ts"

const units = { s: "seconds", m: "minutes", h: "hours", d: "days" } as const

/** `90s`, `10m`, `2h` or `1d`, that the contract already checked. */
const durationOf = (text: string) =>
  Duration.fromInputUnsafe(`${Number(text.slice(0, -1))} ${units[text.slice(-1) as keyof typeof units]}`)

export default program(wait, {
  only: {
    run: Effect.fnUntraced(function*({ timeout }, { caller }) {
      const place = yield* Place
      const folder = yield* place.controller
      if (caller._tag !== "Controller" || folder === undefined) {
        return yield* new Refused({
          rule: "not-registered",
          says: "This chat is not the registered one of a controller, so nothing would wake it",
          satisfy: "In the folder of the controller, run `mstack controller here --tool claude`. If another chat is the controller, do not wait"
        })
      }
      let projects: ReadonlyArray<string> = folder.projects.map(({ name }) => name)
      // Read again each time: a `Place` says what was there when the program started
      const projectsNow = findPlace({ folder: folder.folder, project: undefined, env: place.env }).pipe(
        Effect.flatMap((now) => now.controller),
        Effect.map((now) => {
          if (now === undefined) return projects
          if (now.chat?.id !== caller.chat || now.chat.tool !== caller.tool) return undefined
          projects = now.projects.map(({ name }) => name)
          return projects
        }),
        // Somebody is writing it, or left it wrong. Nothing says that this chat lost its place
        Effect.orElseSucceed(() => projects)
      )
      const waiting = waitForWake(caller.chat, projectsNow)
      const woke = yield* timeout === undefined ? waiting : Effect.timeoutOrElse(waiting, {
        duration: durationOf(timeout),
        orElse: () => Effect.fail(new TimedOut({ says: `nothing needed this chat in ${timeout}` }))
      })
      return { woke, line: woke === "needed" ? wakeLine : replacedLine }
    }),
    print: ({ line }) => line
  }
}, store)
