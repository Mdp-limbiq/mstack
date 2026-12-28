import { Effect } from "effect"
import { dirname, join } from "node:path"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files, Processes } from "../../core/services/platform.ts"

/** Whether the disk that is on `folder` says `local`. Undefined when `mount` has no such line. */
export const isLocalIn = (mounts: string, folder: string): boolean | undefined => {
  const line = mounts.split("\n").find((one) => one.includes(` on ${folder} (`))
  return line === undefined ? undefined : /\((?:[^()]*, )?local(?:, [^()]*)?\)$/.test(line)
}

/** The folder where the disk is, that is the end of the line: it may have spaces. */
export const mountedOn = (df: string): string | undefined => /\s\d+%\s+(\/.*)$/.exec(df.trim().split("\n").at(-1) ?? "")?.[1]

/** With its links followed. Of one that is not there yet, the nearest that is. */
const nearest = (path: string): Effect.Effect<string, never, Files> =>
  Effect.flatMap(Files, (files) => Effect.catch(files.real(path), () => dirname(path) === path ? Effect.succeed(path) : nearest(dirname(path))))

/** They are on this disk, and another program changes them by itself for the ones of other computers. */
const shared = ["Library/Mobile Documents", "Library/CloudStorage"]

export const isLocalDisk = Effect.fnUntraced(function*(home: string, path: string) {
  const processes = yield* Processes
  const folder = yield* nearest(path)
  const homeNow = yield* nearest(home)
  if (shared.some((one) => `${folder}/`.startsWith(`${join(homeNow, one)}/`))) return false
  const ask = (program: string, args: ReadonlyArray<string>) =>
    Effect.map(processes.run(program, args, { env: { LC_ALL: "C" }, timeout: "10 seconds" }), ({ stdout }) => stdout)
  const at = mountedOn(yield* ask("/bin/df", ["-P", folder]))
  const local = at === undefined ? undefined : isLocalIn(yield* ask("/sbin/mount", []), at)
  return local ?? (yield* new Unavailable({ needs: `the disk of ${folder}`, says: "df or mount answered something else" }))
})
