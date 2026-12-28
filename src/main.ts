#!/usr/bin/env node
import { Effect } from "effect"
import type { Layer } from "effect"
import { writeSync } from "node:fs"
import { placeOfWord } from "./core/program/arguments.ts"
import type { AnyProgram } from "./core/program/contract.ts"
import { explain } from "./core/program/execute.ts"
import type { Place } from "./core/program/place.ts"
import { runAsProcess } from "./core/program/shell.ts"
import type { RunOptions } from "./core/program/shell.ts"
import { versionLine } from "./core/program/version.ts"
import { Misused } from "./core/schema/errors.ts"
import type { Unavailable } from "./core/schema/errors.ts"
import type { CallLog } from "./core/services/call-log.ts"
import type { Remote } from "./core/services/remote.ts"
import { importModule } from "./modules.ts"

// `mstack <program> …`. It finds the program and runs it in this same process. It loads no other one.

const print = (text: string) => process.stdout.write(text)

const fail = (says: string, code: 2 | 3) => {
  process.stderr.write(`mstack: ${says}\n`)
  process.exitCode = code
}

const help = async () => {
  const { contracts } = await import("./core/program/contracts/index.ts")
  const rows = contracts.flatMap((one) =>
    Object.entries(one.forms).map(([word, form]) => [word === "only" ? one.name : `${one.name} ${word}`, form.does] as const)
  )
  const width = Math.max(...rows.map(([name]) => name.length))
  print(`Usage: mstack <program> [arguments]\n\n${rows.map(([name, does]) => `  ${name.padEnd(width)}  ${does}\n`).join("")}
\`mstack <program> --help\` says the rest.\n`)
}

const remote = async (): Promise<Layer.Layer<Remote, Unavailable, Place>> => {
  const module = importModule("remote/index")
  if (module === undefined) throw new Error("this build of mstack cannot reach a server")
  return (await module).default as Layer.Layer<Remote, Unavailable, Place>
}

const calls = (): RunOptions["calls"] => {
  const module = importModule("core/state/call-log")
  return module === undefined ? undefined : async () => (await module).default as Layer.Layer<CallLog, Unavailable, Place>
}

const run = async (name: string, args: ReadonlyArray<string>) => {
  const module = importModule(`programs/${name.replace(" ", "/")}`)
  if (module !== undefined) return runAsProcess((await module).default as AnyProgram, { args, remote, calls: calls() })
  // Only now, because it loads the contract of every program
  const { loadProgram } = await import("./programs/index.ts")
  const { code, says } = await Effect.runPromise(
    loadProgram(name).pipe(
      Effect.as({ code: 3 as const, says: "" }),
      Effect.catchCause((cause) => Effect.succeed(explain(cause)))
    )
  )
  fail(`${says.trimEnd()}${code === 2 ? ". `mstack --help` lists them" : ""}`, code === 2 ? 2 : 3)
}

const placeAfterOptions = async (args: ReadonlyArray<string>) => {
  const { contracts } = await import("./core/program/contracts/index.ts")
  return placeOfWord(contracts.filter((one) => one.name.startsWith("account ")), args)
}

const isWord = /^[a-z][a-z-]*$/

const main = async ([name, ...args]: ReadonlyArray<string>) => {
  process.stdout.on("error", () => {})
  if (name === "--version") return print(`${versionLine}\n`)
  if (name === "--help" || name === "-h") return help()
  if (name === undefined) return fail("say which program. `mstack --help` lists them", 2)
  if (!isWord.test(name)) return fail(new Misused({ says: `the name of a program goes first, and \`${name}\` is not one` }).message, 2)
  if (name !== "account") return run(name, args)
  const { accountForms, accountHelp } = await import("./programs/account/index.ts")
  if (args[0] === "--help" || args[0] === "-h") return print(accountHelp)
  if (args[0] === "--version") return print(`${versionLine}\n`)
  const at = args[0]?.startsWith("-") === true ? await placeAfterOptions(args) : 0
  const form = args[at]
  const rest = args.filter((_, index) => index !== at)
  if (!accountForms.some((one) => one === form)) {
    return fail(`\`mstack account\` needs one of: ${accountForms.join(", ")}`, 2)
  }
  return run(`account ${form}`, rest)
}

/** A module that does not load, or what breaks where nobody waits for it. Node would end with 1, that is a refusal. */
const broke = (error: unknown) => {
  writeSync(2, `mstack: could not run: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(3)
}
process.on("uncaughtException", broke)
process.on("unhandledRejection", broke)

await main(process.argv.slice(2)).catch(broke)
