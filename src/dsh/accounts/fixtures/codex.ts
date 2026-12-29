import { Effect } from "effect"
import { delimiter, join } from "node:path"
import { Files } from "../../../core/services/platform.ts"

// A program with the name `codex` that answers what `codex app-server` does, with the shape that codex-cli 0.180.0-alpha.5
// says of itself (`app-server generate-ts`). It reads its answers from the folder that it is given as its own.

export interface CodexSays {
  /** By its method. `error` is what it answers in the place of a result, and nothing is no answer. */
  readonly [method: string]: { readonly result: unknown } | { readonly error: unknown } | undefined
}

const program = `#!/usr/bin/env node
const { appendFileSync, copyFileSync, readFileSync } = require("node:fs")
const { join } = require("node:path")
const home = process.env.CODEX_HOME
const note = (what) => appendFileSync(join(home, "asked.jsonl"), JSON.stringify(what) + "\\n")
note({ args: process.argv.slice(2), env: Object.keys(process.env) })
if (process.argv[2] === "login") {
  const from = join(__dirname, "..", "home")
  if (from !== home) copyFileSync(join(from, "says.json"), join(home, "says.json"))
  process.exit(0)
}
const says = JSON.parse(readFileSync(join(home, "says.json"), "utf8"))
process.stdout.write(JSON.stringify({ method: "account/updated", params: { authMode: "chatgpt" } }) + "\\nnot json\\n")
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line)
  note({ method, params })
  if (id === undefined) return
  if (method === says.ends) process.exit(3)
  const its = says[method]
  if (its !== undefined) process.stdout.write(JSON.stringify({ id, ...its }) + "\\n")
})
`

const seconds = (time: string) => Date.parse(time) / 1000

/** As one that is signed in to a plan with two windows. */
export const signedInAs = (email: string | null, { primary, secondary }: {
  readonly primary?: { readonly used: number; readonly resets: string }
  readonly secondary?: { readonly used: number; readonly resets: string }
} = {}): CodexSays => ({
  initialize: { result: { userAgent: "mstack/0.180.0-alpha.5", codexHome: "/home", platformFamily: "unix", platformOs: "macos" } },
  "account/read": { result: { account: { type: "chatgpt", email, planType: "pro", workspaceName: null }, userId: "user-1", requiresOpenaiAuth: true, workspaceRouting: null } },
  "account/rateLimits/read": {
    result: {
      ordinaryUsageAllowed: true,
      rateLimits: {
        limitId: "codex", limitName: null, normalModelSlug: null, individualLimit: null, spendControlReached: false, planType: "pro", rateLimitReachedType: null,
        primary: primary === undefined ? null : { usedPercent: primary.used, windowDurationMins: 300, resetsAt: seconds(primary.resets) },
        secondary: secondary === undefined ? null : { usedPercent: secondary.used, windowDurationMins: 10_080, resetsAt: seconds(secondary.resets) },
        credits: { hasCredits: false, unlimited: false, balance: "0" }
      },
      rateLimitsByLimitId: null,
      rateLimitResetCredits: { availableCount: 1, credits: null },
      accountId: "account-1",
      rateLimitUpsell: null
    }
  }
})

/** Puts it first in the PATH until the scope closes. `folder` is what an account has in `quota_from`. */
export const makeCodex = Effect.fnUntraced(function*(first: CodexSays | { readonly ends: string }) {
  const files = yield* Files
  const root = yield* Effect.orDie(files.temporaryFolder("a codex "))
  const folder = join(root, "home")
  const says = (what: object, where = folder) => Effect.orDie(files.write(join(where, "says.json"), JSON.stringify(what)))
  yield* says(first)
  yield* Effect.orDie(files.write(join(root, "bin", "codex"), program, 0o755))
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const before = process.env["PATH"]
      process.env["PATH"] = `${join(root, "bin")}${delimiter}${before}`
      return before
    }),
    (before) => Effect.sync(() => void (process.env["PATH"] = before))
  )
  const askedIn = (where: string) => Effect.map(Effect.orDie(files.readIfThere(join(where, "asked.jsonl"))), (text) =>
    (text ?? "").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as { readonly method?: string; readonly args?: ReadonlyArray<string>; readonly env?: ReadonlyArray<string> }))
  return { folder, path: join(root, "bin"), says, asked: askedIn(folder), askedIn }
})
