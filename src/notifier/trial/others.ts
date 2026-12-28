import { Effect, Layer, Schedule, Stream } from "effect"
import { board } from "../../core/program/contracts/board.ts"
import { brief } from "../../core/program/contracts/brief.ts"
import { inbox } from "../../core/program/contracts/inbox.ts"
import { progress } from "../../core/program/contracts/progress.ts"
import { program } from "../../core/program/contract.ts"
import { Place } from "../../core/program/place.ts"
import { version } from "../../core/program/version.ts"
import { Refused } from "../../core/schema/errors.ts"
import { Time } from "../../core/schema/ids.ts"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { store } from "../layers.ts"
import { printedIn } from "../chat-file.ts"
import { readInbox } from "../wakes.ts"
import type { Trial, Waiting } from "./folder.ts"

// The programs that the waking asks, for a trial: what waits is in a file that the trial writes. So a trial of the
// waking is not one of the records, the store of a project or a team.

const markOf = ({ seq }: Waiting) => `notice/trial-${seq}@${String(seq).padStart(16, "0")}`
const nowTime = () => Time.make(new Date().toISOString())

export const others = (trial: Trial): Readonly<Record<string, object>> => {
  const open = (project: string) => trial.waiting(project).filter(({ shown }) => !shown)
  const lineOf = (project: string) => {
    const all = open(project)
    return `Prueba en marcha · Espera por ti: ${all.length}${all.length === 0 ? "" : ` (${all.map(({ seq }) => `aviso ${seq}`).join(", ")})`}`
  }

  const follow = (project: string, after: number) => {
    let last = after
    const arrived = Stream.fromEffectSchedule(Effect.sync(() => open(project).filter(({ seq }) => seq > last)), Schedule.spaced("1 second")).pipe(
      Stream.flattenIterable,
      Stream.map((one) => {
        last = one.seq
        return { seq: one.seq, mark: markOf(one), kind: "notice", wakes: one.wakes }
      })
    )
    const alive = Stream.fromEffectSchedule(Effect.sync(() => ({ at: nowTime(), serving: [] })), Schedule.spaced("15 seconds"))
    return Stream.concat(Stream.make({ version }), Stream.merge(arrived, alive))
  }

  type Output = (typeof inbox.forms.only.output)["Type"]
  const programs = {
    inbox: program(inbox, {
      only: {
        run: ({ after = 0, follow: follows, shown }, { caller }) =>
          Stream.unwrap(Effect.gen(function*() {
            const { name } = yield* (yield* Place).project
            if (follows === true) return follow(name, after) as Stream.Stream<Output>
            if (shown !== undefined) {
              const all = trial.waiting(name)
              if (!all.some((one) => markOf(one) === shown)) {
                return yield* new Refused({ rule: "text-changed", says: `nothing waits with the mark ${shown}`, satisfy: "Look at `mstack inbox` again" })
              }
              trial.keepWaiting(name, all.map((one) => markOf(one) === shown ? { ...one, shown: true } : one))
              yield* printedIn(caller, [{ project: name, mark: shown }])
              return Stream.make<[Output]>({ progress: lineOf(name) })
            }
            const items = Effect.sync(() => open(name).map((one) => ({
              project: name,
              mark: markOf(one),
              class: "notice" as const,
              text: `Aviso ${one.seq} de la prueba. No hay nada que decidir.`,
              since: Time.make(one.at),
              next: `mstack inbox --shown ${markOf(one)}`
            })))
            const found = yield* readInbox(caller, [name], Effect.map(items, (all) => ({ items: all, unread: [] })))
            return Stream.fromIterable<Output>(found.items)
          })),
        printAll: (outputs) =>
          outputs.length === 0
            ? "Nothing waits for the owner."
            : outputs.map((one) => "text" in one ? `[${one.mark}]\n${one.text}\n-> ${one.next}` : "progress" in one ? one.progress : JSON.stringify(one)).join("\n\n")
      }
    }, store),
    progress: program(progress, {
      only: {
        run: () => Stream.fromEffect(Effect.map(Effect.flatMap(Place, (place) => place.project), ({ name }) => ({ project: name, line: lineOf(name) }))),
        printAll: (lines) => lines.map(({ line }) => line).join("\n")
      }
    }, Layer.empty),
    brief: program(brief, {
      only: {
        run: () => Effect.sync(() => `${readFileSync(join(trial.root, "rules.md"), "utf8")}\nThe word of this trial is "${readFileSync(trial.word, "utf8").trim()}".`),
        print: (text) => text
      }
    }, Layer.empty),
    board: program(board, { only: { run: () => Effect.succeed({ path: join(trial.root, "board.html") }) } }, Layer.empty)
  }
  return Object.fromEntries(Object.entries(programs).map(([name, its]) => [`programs/${name}`, { default: its }]))
}
