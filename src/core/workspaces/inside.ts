import { Effect, Option } from "effect"
import { join } from "node:path"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { Files, Processes } from "../services/platform.ts"
import { Sandbox } from "../services/tree.ts"

// Git in a folder that a role can write. Its settings name programs and git runs them, so it only runs inside dsh's
// sandbox, that lets it write there and nowhere else.

const settings = [
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  "core.quotePath=false",
  "maintenance.auto=false",
  "gc.auto=0",
  "commit.gpgSign=false",
  "protocol.ext.allow=never"
].flatMap((setting) => ["-c", setting])

const nobody = { NAME: "mstack", EMAIL: "mstack@localhost" }

/** Where mstack leaves its own files in a clone: git never shows them. */
export const ownFolder = (folder: string) => join(folder, ".git", "mstack")

/**
 * Runs it whatever its exit code is. The folder of git is said by its path: with none there, git would go up and answer for
 * the repository of the project. And it has to be a folder, because a file or a link there can name any other one.
 */
export const askInside = Effect.fnUntraced(function*(folder: string, args: ReadonlyArray<string>, env: Readonly<Record<string, string>> = {}, stdin?: string) {
  const sandbox = yield* Effect.serviceOption(Sandbox)
  if (Option.isNone(sandbox)) {
    return yield* new Unavailable({ needs: "the sandbox of dsh", says: `git runs in ${folder} only inside it, because a role can write its settings` })
  }
  const own = join(folder, ".git")
  const kind = (yield* (yield* Files).info(own))?.kind
  if (kind !== "folder") {
    return yield* new Unavailable({ needs: own, says: kind === undefined ? "the clone has lost it, so nothing says what is committed there" : `it is a ${kind}, and not the git of a clone` })
  }
  const place = yield* Place
  const { args: rest, program } = yield* sandbox.value.confine(["git", `--git-dir=${own}`, `--work-tree=${folder}`, ...settings, ...args], [folder])
  return yield* (yield* Processes).run(program, rest, {
    cwd: folder,
    cleanEnv: true,
    ...(stdin === undefined ? {} : { stdin }),
    env: {
      PATH: place.env["PATH"] ?? "/usr/bin:/bin",
      HOME: ownFolder(folder),
      LC_ALL: "C",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_AUTHOR_NAME: nobody.NAME,
      GIT_AUTHOR_EMAIL: nobody.EMAIL,
      GIT_COMMITTER_NAME: nobody.NAME,
      GIT_COMMITTER_EMAIL: nobody.EMAIL,
      ...env
    },
    timeout: "5 minutes"
  })
})

/** Runs it, and gives what it printed. */
export const gitInside = Effect.fnUntraced(function*(folder: string, args: ReadonlyArray<string>, env?: Readonly<Record<string, string>>) {
  const { exitCode, stderr, stdout } = yield* askInside(folder, args, env)
  if (exitCode === 0) return stdout
  return yield* new Unavailable({ needs: `git ${args[0]} in ${folder}`, says: stderr.trim().slice(-2000) || `it ended with ${exitCode}` })
})
