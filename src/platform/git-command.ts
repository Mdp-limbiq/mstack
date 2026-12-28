import { Effect } from "effect"
import { GitRefused } from "../core/services/platform.ts"
import type { RunOptions } from "../core/services/platform.ts"
import { run, runForBytes } from "./process.ts"

/**
 * What the settings of a person must not change. The hooks of the project are for a person's commands: here they would
 * run in the middle of a merge. Nothing is packed in the background, because it would outlive the command.
 */
const settings = [
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  "core.quotePath=false",
  "maintenance.auto=false",
  "gc.auto=0",
  "commit.gpgSign=false",
  "log.showSignature=false",
  "merge.directoryRenames=false"
].flatMap((setting) => ["-c", setting])

/** The ones that say how to sign in or where the settings are. Any other could point git at another repository. */
const kept = /^GIT_(?:SSH|SSH_COMMAND|SSH_VARIANT|ASKPASS|EXEC_PATH|CONFIG_GLOBAL|CONFIG_SYSTEM|CONFIG_NOSYSTEM)$/

const environment = (options: RunOptions): Record<string, string> => {
  const env: Record<string, string> = {}
  if (!options.cleanEnv) {
    for (const [name, value] of Object.entries(process.env)) {
      if (value !== undefined && (!name.startsWith("GIT_") || kept.test(name))) env[name] = value
    }
  }
  return { ...env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", GIT_OPTIONAL_LOCKS: "0", ...options.env }
}

/** An address may have a password in it, and what git says goes to logs and records. */
export const withoutSecrets = (text: string) => text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, "$1***@")

export const refused = (command: string, exitCode: number, stderr: string) =>
  new GitRefused({ command, exitCode, stderr: withoutSecrets(stderr).trim().slice(-4000) })

const whole = (repo: string, args: ReadonlyArray<string>, options: RunOptions) =>
  [
    "git",
    ["-C", repo, "--literal-pathspecs", ...settings, ...args],
    { ...options, cleanEnv: true, env: environment(options) }
  ] as const

/** Runs git and gives whatever it answered. */
export const ask = (repo: string, args: ReadonlyArray<string>, options: RunOptions = {}) =>
  run(...whole(repo, args, options))

/** The same, for what may not be a text. */
export const askForBytes = (repo: string, args: ReadonlyArray<string>, options: RunOptions = {}) =>
  runForBytes(...whole(repo, args, options))

/** Runs git and gives what it printed. Any code but 0 is `GitRefused`. */
export const git = Effect.fnUntraced(function*(repo: string, args: ReadonlyArray<string>, options?: RunOptions) {
  const { exitCode, stderr, stdout } = yield* ask(repo, args, options)
  return exitCode === 0 ? stdout : yield* refused(args[0] ?? "", exitCode, stderr)
})

/** A name that starts with a hyphen would be an option. */
export const names = (command: string, all: ReadonlyArray<string>) => {
  const wrong = all.find((name) => name === "" || name.startsWith("-"))
  return wrong === undefined ? Effect.void : Effect.fail(refused(command, 128, `"${wrong}" is not a name`))
}

/** The parts of an answer that git separates and ends with a zero. */
export const parts = (text: string) => text === "" ? [] : text.replace(/\0$/, "").split("\0")
