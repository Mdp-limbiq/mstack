import { Effect } from "effect"
import { release, type } from "node:os"
import { dirname } from "node:path"
import { Place } from "../../core/program/place.ts"
import { canonical } from "../../core/schema/hash.ts"
import { Files } from "../../core/services/platform.ts"
import { runHere, whichHere } from "./here.ts"
import { foldersOfServices } from "./services.ts"

/** What the checks of a project may run with. The result of a check belongs to these versions. */
const known: Readonly<Record<string, ReadonlyArray<string>>> = {
  node: ["--version"],
  npm: ["--version"],
  pnpm: ["--version"],
  yarn: ["--version"],
  bun: ["--version"],
  deno: ["--version"],
  git: ["--version"],
  python3: ["--version"],
  uv: ["--version"],
  ruby: ["--version"],
  go: ["version"],
  rustc: ["--version"]
}

/** With the PATH of the services, that the checks have. Out of any project, that may ask for another version. With no network: one that is not there is not brought for this. */
const versionOf = Effect.fnUntraced(function*(name: string, program: string, folders: ReadonlyArray<string>) {
  const { env } = yield* Place
  const { exitCode, stdout } = yield* runHere(program, known[name]!, {
    cwd: env["HOME"] ?? "/",
    // `go version` leaves its counts in the home of the owner
    env: { PATH: folders.join(":"), COREPACK_ENABLE_NETWORK: "0", TEST_TELEMETRY_DIR: yield* (yield* Files).temporaryFolder("mstack-go-") },
    timeout: "20 seconds"
  })
  const line = stdout.trim().split("\n")[0]?.trim() ?? ""
  return exitCode === 0 && line !== "" ? line : undefined
}, Effect.scoped, Effect.orElseSucceed(() => undefined))

/** By name, and the system. One that is not there, or that does not say it, is left out. */
export const toolVersions = Effect.gen(function*() {
  const folders = yield* foldersOfServices
  const git = yield* whichHere("git", folders)
  const hasGit = git !== undefined && (yield* versionOf("git", git, folders)) !== undefined
  const found = yield* Effect.forEach(Object.keys(known), (name) =>
    Effect.gen(function*() {
      const program = yield* whichHere(name, folders)
      // A Mac with no tools of Apple has these names all the same, and to call one opens a window that offers them
      if (program === undefined || (!hasGit && dirname(program) === "/usr/bin")) return []
      const version = yield* versionOf(name, program, folders)
      return version === undefined ? [] : [[name, version] as const]
    }), { concurrency: 4 })
  return Object.fromEntries([...found.flat(), ["system", `${type()} ${release()}`] as const].sort(([a], [b]) => (a < b ? -1 : 1)))
})

export type ToolVersions = Readonly<Record<string, string>>
export const printTools = (versions: ToolVersions): string => `${JSON.stringify(versions, null, 2)}\n`

/** What `src/core/tree` reads. Undefined when it was never written, or is not what this writes. */
export const recordedTools = Effect.fnUntraced(function*(path: string) {
  const text = yield* (yield* Files).readIfThere(path)
  if (text === undefined) return undefined
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as ToolVersions : undefined
  } catch {
    return undefined
  }
})

/** The names of the ones that are not as they were recorded. */
export const changedTools = (before: ToolVersions, now: ToolVersions): ReadonlyArray<string> =>
  [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((name) => canonical(before[name] ?? null) !== canonical(now[name] ?? null)).sort()
