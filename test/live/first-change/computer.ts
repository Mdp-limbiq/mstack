import { Cause, Effect } from "effect"
import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { callerVariable } from "../../../src/core/program/caller.ts"
import { parseYaml, printYaml } from "../../../src/core/schema/codec.ts"
import type { MstackYaml } from "../../../src/core/schema/records/mstack-yaml.ts"
import type { Project } from "../../../src/core/schema/records/project.ts"
import { Files, Git, Processes } from "../../../src/core/services/platform.ts"
import { endLeft } from "../../../src/dsh/supervisor/outside/left.ts"

// The computer of the owner for the first change: a project that somebody had, `mstack` as it was built, the chat that is
// its controller, and what the computer keeps running. Everything is asked as they would, with programs in a shell.

/** The repository that was made for this. `propuestas/vencimiento.patch` has the fault. */
const product = join(import.meta.dirname, "facturas")
export const mstackBuilt = join(import.meta.dirname, "../../../dist/mstack.mjs")

export interface ComputerOptions {
  /** Where the project is made. It may not be there yet. */
  readonly folder: string
  /** The home of the owner, with its `.mstack` and an account that is open in it. */
  readonly home: string
  readonly mstack: string
  /** Only for mstack. The product runs without it. */
  readonly env?: Readonly<Record<string, string>> | undefined
  /** For what the owner has to know of what this did by itself. */
  readonly print: (text: string) => Effect.Effect<void>
}

export interface Said {
  readonly code: number
  readonly out: string
  readonly err: string
}

const person = ["-c", "user.name=Owner", "-c", "user.email=owner@example.com"]

export const makeComputer = Effect.fnUntraced(function*({ env: more, folder, home, mstack, print }: ComputerOptions) {
  const files = yield* Files
  const git = yield* Git
  const processes = yield* Processes
  if ((yield* files.info(mstack)) === undefined) return yield* Effect.die(new Error(`there is no ${mstack}: npm run build`))

  yield* files.makeFolder(folder, 0o700)
  const root = yield* files.real(folder)
  const project = join(root, "facturas")
  yield* files.copyFolder(product, project)
  yield* git.run(project, ["init", "--quiet", "--initial-branch=main"])
  const commit = (message: string) =>
    Effect.andThen(git.run(project, ["add", "--all"]), git.run(project, [...person, "commit", "--quiet", "-m", message]))
  yield* commit("Start the project")

  const env = {
    PATH: `${dirname(process.execPath)}:${process.env["PATH"] ?? "/usr/bin:/bin"}`,
    HOME: home,
    TMPDIR: process.env["TMPDIR"] ?? "/tmp",
    LANG: "en_US.UTF-8"
  }
  const run = Effect.fnUntraced(function*(cwd: string, its: Readonly<Record<string, string>>, args: ReadonlyArray<string>, stdin?: string) {
    const { exitCode, stderr, stdout } = yield* processes.run(process.execPath, [mstack, ...args], {
      cwd,
      cleanEnv: true,
      env: { ...env, ...more, ...its },
      ...(stdin === undefined ? {} : { stdin })
    })
    return { code: exitCode, out: stdout.trimEnd(), err: stderr.trimEnd() } satisfies Said
  })
  /** What has to work, or there is nothing to go on with. */
  const must = <E, R>(what: string, said: Effect.Effect<Said, E, R>) =>
    Effect.flatMap(said, ({ code, err, out }) => code === 0 ? Effect.succeed(out) : Effect.die(new Error(`${what} ended with ${code}:\n${err}\n${out}`)))

  /**
   * With no supervisor nobody ends its dsh, and the team goes on with the account. One that is still starting has no row,
   * so it is looked for by its folder. Gives how many there were.
   */
  const endAllLeft = Effect.gen(function*() {
    const ofDsh = new Set((yield* processes.withMarker("DSH_HOME")).map(({ pid }) => pid))
    const alone = (yield* processes.orphansIn(project)).filter(({ pid }) => ofDsh.has(pid))
    const ended = yield* Effect.forEach(alone, (one) => processes.endGroup(one, "10 seconds"))
    return ended.filter((did) => did).length + (yield* endLeft(project))
  })

  /** What the owner says of their product once `init` wrote the file. */
  const describeProduct = Effect.gen(function*() {
    const file = join(project, "mstack.yaml")
    const its = (yield* Effect.fromResult(parseYaml(yield* files.read(file)))) as typeof MstackYaml.Encoded
    yield* files.write(file, printYaml({
      ...its,
      checks: { ...its.checks, quick: "npm run check:quick" },
      judges: [...its.judges ?? [], "test/"],
      product: ["command"],
      start: "docs/uso.md",
      documents: ["docs/", "README.md"]
    }), 0o644)
    yield* commit("Say how the product is checked and used")
  })

  const chat = randomUUID()
  const office = `${project}-controller`
  const inChat = { CLAUDE_CODE_SESSION_ID: chat }
  /** A command of the chat, in the folder of the controller. */
  const say = (args: ReadonlyArray<string>, stdin?: string) => run(office, inChat, args, stdin)
  const does = (args: ReadonlyArray<string>, stdin?: string) => must(`mstack ${args.join(" ")}`, say(args, stdin))

  return {
    root,
    project,
    office,
    chat,
    mstackHome: join(home, ".mstack"),
    say,
    does,
    /** What it gives with `--json`: a list has one for each line. */
    asks: <A>(...args: ReadonlyArray<string>) =>
      Effect.map(does([...args, "--json"]), (out) => out.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as A)),
    /** `init` from a chat in the project, what the owner says of its product, and `controller here` in the folder that it made. */
    begin: Effect.fnUntraced(function*(first: Partial<typeof Project.Encoded>) {
      const made = yield* must("mstack init", run(project, inChat, ["init"], printYaml(first)))
      yield* describeProduct
      return [made, yield* does(["controller", "here", "--tool", "claude"])]
    }),
    describeProduct,
    endLeft: endAllLeft,
    /** As the service of the computer does. It ends with `--stop`, or with the scope, and then nothing of it goes on. */
    supervise: Effect.gen(function*() {
      yield* Effect.addFinalizer(() =>
        Effect.matchCauseEffect(endAllLeft, {
          onFailure: (cause) => print(`something of ${project} may still be running, and it could not be ended: ${Cause.pretty(cause)}`),
          onSuccess: (count) => count === 0 ? Effect.void : print(`mstack supervise left ${count} programs running, and they were ended`)
        }))
      return yield* processes.start(process.execPath, [mstack, "supervise"], {
        cwd: project,
        cleanEnv: true,
        env: { ...env, ...more, [callerVariable]: "service" },
        logTo: join(root, "supervise.log"),
        endAfter: "30 seconds"
      })
    }),
    git: (...args: ReadonlyArray<string>) => Effect.map(git.run(project, args), (text) => text.trim()),
    /**
     * What the product says as it is in a commit. Nobody may have read that code yet, so it runs with nothing that it can
     * write or start.
     */
    product: Effect.fnUntraced(function*(at: string, ...args: ReadonlyArray<string>) {
      const its = yield* files.temporaryFolder("mstack product ")
      const { exitCode } = yield* processes.run("/bin/sh", ["-c", `git -C "$1" archive "$2" | tar -x -C "$3"`, "sh", project, at, its])
      if (exitCode !== 0) return yield* Effect.die(new Error(`git has no ${at}`))
      const there = yield* files.real(its)
      const said = yield* processes.run(process.execPath, ["--permission", `--allow-fs-read=${there}`, "facturas.mjs", ...args], { cwd: there, cleanEnv: true, env })
      return (said.stdout + said.stderr).trim()
    }, Effect.scoped)
  }
})
export type Computer = Effect.Success<ReturnType<typeof makeComputer>>
