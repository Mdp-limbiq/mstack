import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { spawn } from "node:child_process"
import { chmodSync, rmSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"
import { vi } from "vitest"
import { version } from "../core/program/version.ts"
import { chat, makeTwo } from "./fixtures/two.ts"
import type { Two } from "./fixtures/two.ts"

// Through the `ssh` and the `sshd` of this computer: what a program of the server gets, and what comes back.

describe("a command there", () => {
  it.live("gets the same arguments, the same bytes, who calls and the hour of here, and gives the same end", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      vi.stubEnv("TZ", "Asia/Tokyo")
      two.answers({ send: { code: 4, echoes: true, out: "yes", err: "a line of 1,5 €\n" } })
      const input = Buffer.from("$1500 \"x\" 'y' `z`\n\0ñ\n")
      const args = ["general-cto", "--text", "it's $HOME `id` \\ \"two\"\nlines ñ", ""]
      const id = randomUUID()
      const { code, err, out } = yield* two.run("send", args, { input, caller: chat, requestId: id })
      assert.deepStrictEqual({ code, err, out }, { code: 4, err: "a line of 1,5 €\n", out: input.toString() })
      const [arrived] = two.arrived()
      assert.deepStrictEqual(arrived!.args, ["--project", two.project.path, "--request-id", id, ...args])
      assert.strictEqual(Buffer.from(arrived!.input, "base64").toString(), input.toString())
      assert.strictEqual(arrived!.caller, "controller:claude:chat-1")
      assert.strictEqual(arrived!.zone, "Asia/Tokyo")
    }).pipe(Effect.scoped))

  it.live("goes with the others through one connection", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      yield* two.run("status2")
      yield* Effect.all([two.run("a"), two.run("b"), two.writes("c")], { concurrency: 3 })
      assert.strictEqual(two.link.open(), 1)
      assert.strictEqual(two.arrived().length, 4)
    }).pipe(Effect.scoped))

  it.live("a server with another version is told which side to update, and does nothing", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      two.answers({ version: "2.1.0" })
      assert.include((yield* Effect.flip(two.run("inbox"))).message, "Update this computer")
      two.answers({ version: "1.9.3" })
      assert.include((yield* Effect.flip(two.writes("answer", ["x"]))).message, "Update casa")
      assert.deepStrictEqual([two.arrived(), yield* two.machine.rows("pending")], [[], []])
      two.answers({ version: "2.0.99" })
      assert.strictEqual((yield* two.run("inbox")).code, 0)
      assert.strictEqual(yield* two.remote.version("casa"), "2.0.99")
    }).pipe(Effect.scoped))

  it.live("a server with no mstack says so, and what was given is not kept", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      rmSync(two.program)
      const error = yield* Effect.flip(two.writes("answer", ["x"]))
      assert.include(error.message, "mstack in casa: `ssh casa mstack --version` has to work")
      assert.deepStrictEqual(yield* two.machine.rows("pending"), [])
    }).pipe(Effect.scoped))

  it.live("what the shell of the server prints first is not of the program", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      // Read by the shell of this user, whichever it is, that starts in the home of the server
      for (const name of [".zshenv", ".bashrc"]) writeFileSync(`${two.server}/${name}`, "echo welcome; echo careful >&2\n")
      two.answers({ inbox: { out: "one\n", err: "two\n" } })
      assert.deepStrictEqual(yield* two.run("inbox"), { code: 0, out: "one\n", err: "two\n" })
    }).pipe(Effect.scoped))

  it.live("a code that is not of mstack is not a result", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      two.answers({ inbox: { code: 137 } })
      assert.include((yield* Effect.flip(two.run("inbox"))).message, "`mstack inbox` was killed there (signal 9)")
      chmodSync(two.program, 0o644)
      assert.include((yield* Effect.flip(two.run("inbox"))).message, "has to work")
    }).pipe(Effect.scoped))
})

describe("mstack account add, that asks the owner for things", () => {
  /** With a terminal of its own, that `script` makes, where the owner types that. It does not take the input of Node as it is. */
  const atTerminal = (two: Two, typed: string) =>
    Effect.promise(() =>
      new Promise<string>((done) => {
        const file = fileURLToPath(new URL("fixtures/at-terminal.ts", import.meta.url))
        const child = spawn("/bin/sh", ["-c", "cat | /usr/bin/script -q /dev/null \"$0\" \"$1\"", process.execPath, file], { cwd: two.home, env: { ...process.env, HOME: two.home } })
        let said = ""
        child.stdout.setEncoding("utf8").on("data", (part: string) => {
          said += part
          if (part.includes("The key:")) child.stdin.write(typed)
          if (said.includes("ended with")) child.stdin.end()
        })
        child.on("close", () => done(said))
      }))

  it.live("has the terminal of the owner there, and with no connection it is not kept", () =>
    Effect.gen(function*() {
      const two = yield* makeTwo
      writeFileSync(two.program, `#!/bin/sh
[ "$1" = --version ] && { echo "mstack ${version}"; exit 0; }
[ -t 0 ] || exit 2
echo "$MSTACK_CALLER $1"; stty -echo; printf 'The key:'; read key; stty echo
echo; echo "it has \${#key} letters"; exit 1
`)
      const said = yield* atTerminal(two, "secret\n")
      assert.include(said, "owner:terminal account")
      assert.include(said, "it has 6 letters")
      assert.include(said, "ended with [1]")
      assert.notInclude(said, "secret")
      writeFileSync(two.program, `#!/bin/sh\n[ "$1" = --version ] && { echo "mstack ${version}"; exit 0; }\nkill -9 $$\n`)
      assert.include(yield* atTerminal(two, ""), "it was killed there (signal 9)")
      yield* Effect.promise(two.link.close)
      assert.include(yield* atTerminal(two, ""), "there is no connection with it")
      assert.deepStrictEqual(yield* two.machine.rows("pending"), [])
    }).pipe(Effect.scoped))
})
