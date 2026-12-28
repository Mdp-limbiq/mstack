import child from "node:child_process"
import { appendFileSync } from "node:fs"
import fs from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { DatabaseSync } from "node:sqlite"

// For `--import`: before each thing that the program is about to leave outside of itself (a file, a git that writes, the end
// of a transaction) it counts one, and at the number that it was given it is killed. So a test can cut it at each of them.

const at = Number(process.env["MSTACK_TEST_KILL_AT"] ?? 0)
const steps = process.env["MSTACK_TEST_STEPS"]!
const merging = JSON.parse(process.env["MSTACK_TEST_CALL"] ?? "{}").program === "merge"
let count = 0

const step = (what: string) => {
  count += 1
  if (at === 0) appendFileSync(steps, `${what}\n`)
  if (count !== at) return
  process.kill(process.pid, "SIGKILL")
  // The signal may take a moment, and nothing more is done meanwhile
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
}

const files = fs as unknown as Record<string, (...args: ReadonlyArray<unknown>) => Promise<unknown>>
for (const name of ["writeFile", "rename", "link", "rm", "mkdir", "copyFile", "chmod"]) {
  const real = files[name]!
  files[name] = (...args) => {
    step(`${name} ${args.slice(0, 2).filter((one) => typeof one === "string" && one.length < 400).join(" ")}`)
    return real(...args)
  }
}

/** The ones that only look. */
const looks = new Set([
  "rev-parse", "cat-file", "ls-tree", "for-each-ref", "diff-tree", "diff", "merge-base", "log", "show", "status", "rev-list", "ls-files",
  "merge-tree", "config", "remote", "symbolic-ref", "hash-object", "version", "--version", "check-ignore", "diff-index", "diff-files", "show-ref"
])
const verbOf = (args: ReadonlyArray<string>) => {
  for (let at = 0; at < args.length; at += 1) {
    if (["-c", "-C", "--git-dir", "--work-tree", "--exec-path"].includes(args[at]!)) at += 1
    else if (!args[at]!.startsWith("-") || args[at] === "--version") return args.slice(at)
  }
  return []
}
const spawn = child.spawn
child.spawn = ((program: string, args: ReadonlyArray<string> = [], ...rest: ReadonlyArray<unknown>) => {
  const [verb = "", ...its] = program.endsWith("git") ? verbOf(args) : [program]
  if (!looks.has(verb) && !/\/?(ps|sysctl|vm_stat|df|mount|pmset|launchctl)$/.test(verb)) step(`${program.split("/").at(-1)} ${[verb, ...its].join(" ").slice(0, 200)}`)
  return (spawn as (...all: ReadonlyArray<unknown>) => unknown)(program, args, ...rest)
}) as typeof child.spawn
syncBuiltinESMExports()

const ends = (sql: string) => /^\s*(commit|release)\b/i.test(sql)
const { exec, prepare } = DatabaseSync.prototype
DatabaseSync.prototype.exec = function(sql) {
  if (ends(sql)) step("commit")
  return exec.call(this, sql)
}
DatabaseSync.prototype.prepare = function(sql, ...rest) {
  const its = prepare.call(this, sql, ...rest)
  // The queue row and the notice are two statements of the same transaction.
  const insert = merging ? /^\s*insert into "?([a-z_]+)"?(?=\s|\()/i.exec(sql)?.[1] : undefined
  const boundary = insert === "approval" || insert === "outbox" ? `insert ${insert}` : "commit"
  if (boundary === "commit" && !ends(sql)) return its
  for (const name of ["run", "all", "get", "iterate"] as const) {
    const real = its[name].bind(its) as (...args: ReadonlyArray<unknown>) => unknown
    Object.defineProperty(its, name, { value: (...args: ReadonlyArray<unknown>) => (step(boundary), real(...args)) })
  }
  return its
}
