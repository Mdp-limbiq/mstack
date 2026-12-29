import { Effect } from "effect"
import { isAbsolute, join, resolve } from "node:path"
import { Place } from "../../core/program/place.ts"
import { Files, Processes } from "../../core/services/platform.ts"
import type { RunOptions } from "../../core/services/platform.ts"

// Programs with the environment of this call, and nothing of the process that a test runs in.

const given = Effect.map(Place, ({ env }) => Object.fromEntries(Object.entries(env).filter((one): one is [string, string] => one[1] !== undefined)))

export const runHere = Effect.fnUntraced(function*(program: string, args: ReadonlyArray<string>, options: Omit<RunOptions, "cleanEnv"> = {}) {
  return yield* (yield* Processes).run(program, args, { ...options, cleanEnv: true, env: { ...yield* given, ...options.env } })
})

export const foldersOfPath = Effect.map(Place, ({ env }) => [...new Set((env["PATH"] ?? "").split(":").filter(isAbsolute))])

export const inNpx = (path: string) => path.split("/").includes("_npx")

/** npm and npx prepend these folders for a single call. */
export const shellFolder = (folder: string) => !inNpx(folder) && !resolve(folder).endsWith("/node_modules/.bin")

/** Where a program of the PATH is, or undefined. `folders`: of another PATH. */
export const whichHere = Effect.fnUntraced(function*(name: string, folders?: ReadonlyArray<string>) {
  const files = yield* Files
  for (const folder of folders ?? (yield* foldersOfPath)) {
    const path = join(folder, name)
    const info = yield* files.real(path).pipe(Effect.flatMap(files.info), Effect.orElseSucceed(() => undefined))
    if (info?.kind === "file" && (info.mode & 0o111) !== 0) return path
  }
  return undefined
})
