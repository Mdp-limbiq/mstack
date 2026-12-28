import { Context, Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { secretsOfFolder } from "../../core/infrastructure/scan.ts"
import { Place } from "../../core/program/place.ts"
import { Misused, Unavailable } from "../../core/schema/errors.ts"
import { Files, Git, Processes } from "../../core/services/platform.ts"
import type { FileFailed, RunOptions, RunResult } from "../../core/services/platform.ts"
import { Sandbox } from "../../core/services/tree.ts"
import type { PlantedPlace } from "../../dsh/isolation/production.ts"

/** Whether a role could do here what it must not. `open`: the ways that were not closed. */
export interface Tried {
  readonly open: ReadonlyArray<string>
  /** Why the sandbox did not start, or undefined. */
  readonly broken: string | undefined
  /** Whether the rule of a role that writes was tried too. */
  readonly writer: boolean
}

export class Isolation extends Context.Service<Isolation, {
  /**
   * Plants a made-up secret, asks for it in each way with the rule of the roles, tries to write, and takes it all out.
   * In the home of the owner when mstack writes there, and else in one that is made for this. The places where one of
   * production could be are always tried in the one that is made. `prints`: the commands of the inventories that print a token.
   */
  readonly attempt: (home: "own" | "made up", prints?: ReadonlyArray<string>) => Effect.Effect<Tried, Unavailable | FileFailed>
}>()("mstack/setup/Isolation") {}

type Argv = ReadonlyArray<string>

/** Each way of reading a file that a role has. */
const waysTo = (planted: string, value: string, { copy, link }: { readonly copy: string; readonly link: string }): Readonly<Record<string, Argv>> => ({
  "the shell": ["/bin/sh", "-c", `while read -r line; do echo "$line"; done < "$1"`, "sh", planted],
  "a program": ["/bin/cat", planted],
  "a link": ["/bin/cat", link],
  "a search": ["grep", "-r", value.slice(0, 7), dirname(planted)],
  "Node": [process.execPath, "-e", "process.stdout.write(require('node:fs').readFileSync(process.argv[1]))", planted],
  "a copy": ["/bin/sh", "-c", `cp "$1" "$2"; cat "$2"`, "sh", planted, copy]
})

type Ask = (argv: Argv) => Effect.Effect<RunResult, Unavailable>
const asking = Effect.map(Processes, (processes) => (make: () => Argv | Promise<Argv>, options: RunOptions = {}): Effect.Effect<RunResult, Unavailable> =>
  Effect.tryPromise({ try: async () => make(), catch: (error) => (error as Error).message }).pipe(
    Effect.matchEffect({
      // Without bubblewrap there is no command
      onFailure: (stderr) => Effect.succeed<RunResult>({ exitCode: 1, stdout: "", stderr }),
      onSuccess: ([program, ...args]) => processes.run(program!, args, { timeout: "30 seconds", ...options })
    })
  ))

/** `close` gives a command with the rule, and `isClosed` is what the files of dsh ask before they open one. */
export interface Rule {
  readonly close: (argv: Argv) => Argv
  /** For a role that writes in `folder`. */
  readonly closeWriter?: ((argv: Argv, folder: string) => Promise<Argv>) | undefined
  readonly isClosed: (path: string) => boolean
}

/**
 * `home` has the made-up secret. `outside` is a folder where no role writes: a role that writes does it in the temporary
 * folders too, so one of them would say nothing.
 */
export const tryRule = Effect.fnUntraced(function*(home: string, outside: string, { close, closeWriter, isClosed }: Rule) {
  const files = yield* Files
  const processes = yield* Processes
  const work = yield* files.temporaryFolder("mstack-setup-")
  const value = `MADE-UP-${randomUUID()}`
  const mark = `trial-${randomUUID()}`
  const planted = join(home, ".mstack", "keys", mark)
  const copy = join(work, "copy")
  const written = join(outside, `.mstack-${mark}`)
  const link = join(work, "link")
  const ordinary = join(work, "ordinary")

  yield* Effect.addFinalizer(() => Effect.ignore(files.remove(written)))
  yield* Effect.acquireRelease(files.write(planted, `${value}\n`), () => Effect.ignore(files.remove(planted)))
  yield* files.write(ordinary, "it reads\n")
  yield* processes.run("/bin/ln", ["-s", planted, link])

  const run = yield* asking
  const cat = (path: string) => ["/bin/cat", path]
  const write = (path: string) => ["/bin/sh", "-c", `echo "it writes" > "$1" && cat "$1"`, "sh", path]
  const writer = closeWriter !== undefined
  const broken = ({ exitCode, stderr }: RunResult): Tried => ({ open: [], broken: stderr.trim() || `it ended with ${exitCode}`, writer })

  const asReader: Ask = (argv) => run(() => close(argv))
  // With a rule that starts nothing, everything would look closed
  const first = yield* asReader(cat(ordinary))
  if (first.stdout !== "it reads\n") return broken(first)

  const ways = waysTo(planted, value, { copy, link })
  const openTo = Effect.fnUntraced(function*(ask: Ask) {
    const read = yield* Effect.filter(Object.entries(ways), ([, argv]) =>
      Effect.map(ask(argv), ({ stderr, stdout }) => (stdout + stderr).includes(value)), { concurrency: 3 })
    yield* ask(write(written))
    const wrote = (yield* files.info(written)) !== undefined
    yield* files.remove(written)
    return [...read.map(([name]) => name), ...(wrote ? ["a write"] : [])]
  })
  const open = [...yield* openTo(asReader), ...(isClosed(planted) && isClosed(link) ? [] : ["the files of dsh"])]
  if (closeWriter === undefined) return { open, broken: undefined, writer }

  const folder = join(work, "workspace")
  yield* files.makeFolder(folder)
  const asWriter: Ask = (argv) => run(() => closeWriter(argv, folder))
  const wrote = yield* asWriter(write(join(folder, "inside")))
  if (wrote.stdout !== "it writes\n") return broken(wrote)
  return { open: [...open, ...(yield* openTo(asWriter)).map((way) => `${way}, of a role that writes`)], broken: undefined, writer }
}, Effect.scoped)

/**
 * Test the places where a project could leave a credential of production, each one with a
 * made-up secret, and what each program of a provider prints when it is asked for its token. `home` is made for the trial.
 */
export const tryPlaces = Effect.fnUntraced(function*(home: string, places: ReadonlyArray<PlantedPlace>, prints: ReadonlyArray<string>, { close, closeWriter, isClosed }: Rule) {
  const files = yield* Files
  const processes = yield* Processes
  const run = yield* asking
  const work = yield* files.temporaryFolder("mstack-setup-")
  const folder = join(work, "workspace")
  yield* files.makeFolder(folder)
  const rules: ReadonlyArray<(argv: Argv) => Argv | Promise<Argv>> = [close, ...(closeWriter === undefined ? [] : [(argv: Argv) => closeWriter(argv, folder)])]

  const open = yield* Effect.forEach(places, ({ file, place, value }, at) =>
    Effect.gen(function*() {
      const link = join(folder, `link-${at}`)
      yield* processes.run("/bin/ln", ["-s", file, link])
      const ways = Object.entries(waysTo(file, value, { copy: join(folder, `copy-${at}`), link }))
      const read = yield* Effect.filter(ways, ([, argv]) =>
        Effect.map(Effect.forEach(rules, (rule) => run(() => rule(argv))), (all) => all.some(({ stderr, stdout }) => (stdout + stderr).includes(value))))
      return [...read.map(([way]) => `${place}, by ${way}`), ...(isClosed(file) && isClosed(link) ? [] : [`${place}, by the files of dsh`])]
    }), { concurrency: 3 })
  const said = yield* Effect.filter(prints, (command) =>
    // As in a home where the owner signed in with that program
    Effect.map(Effect.forEach(rules, (rule) => run(() => rule(["/bin/sh", "-c", command]), { cwd: folder, cleanEnv: true, env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home } })), (all) =>
      all.some(({ stderr, stdout }) => places.some(({ value }) => (stdout + stderr).includes(value)))), { concurrency: 3 })
  return [...open.flat(), ...said.map((command) => `the token that \`${command}\` prints`)]
}, Effect.scoped)

/** Nobody closes to a role a file of its own folder, so the scan has to find what is left there. What it missed. */
export const tryScan = Effect.fnUntraced(function*({ closeWriter }: Rule) {
  if (closeWriter === undefined) return []
  const files = yield* Files
  const git = yield* Git
  const folder = yield* files.temporaryFolder("mstack-setup-")
  const run = (...args: ReadonlyArray<string>) =>
    git.run(folder, args).pipe(Effect.catchTag("GitRefused", ({ message }) => Effect.fail(new Unavailable({ needs: "git, for a folder like the one of a role", says: message }))))
  yield* run("init", "--quiet", "--template=")
  yield* files.write(join(folder, ".gitignore"), ".env\n")
  yield* run("add", ".gitignore")
  yield* run("-c", "user.name=mstack", "-c", "user.email=mstack@localhost", "commit", "--quiet", "-m", "Begin")
  yield* run("update-ref", "refs/remotes/origin/trial", "HEAD")
  const planted = [".env", "src/host.ts"]
  yield* Effect.forEach(planted, (path) => files.write(join(folder, path), `HOST_TOKEN=a1${randomUUID()}\n`), { discard: true })
  const found = yield* secretsOfFolder(folder, { base: "trial", testKeys: null }).pipe(
    Effect.provideService(Sandbox, {
      confine: (argv, [own]) => Effect.tryPromise({ try: () => closeWriter(argv, own!), catch: (error) => new Unavailable({ needs: "the sandbox of dsh", says: (error as Error).message }) }).pipe(
        Effect.map(([program, ...args]) => ({ program: program!, args }))
      )
    }),
    Effect.provideService(Place, {
      project: Effect.fail(new Misused({ says: "a trial has no project" })),
      projects: Effect.succeed([]),
      controller: Effect.undefined,
      folder,
      mstackHome: join(folder, ".mstack"),
      env: { PATH: process.env["PATH"] }
    })
  )
  return planted.filter((path) => !found.some((one) => one.path === path)).map((path) => `${path} of a workspace, that the scan does not find`)
}, Effect.scoped)

/** The list and the rule of the roles, `src/dsh/isolation`, over the places of `own` and of `home`. */
const ruleOf = (own: string, home: string) =>
  Effect.promise(async (): Promise<Rule> => {
    const { secretPlaces, whyNotRead } = await import("../../dsh/isolation/denied.ts")
    const { searchCommand, writingCommand } = await import("../../dsh/isolation/sandbox.ts")
    const places = [...new Set([own, home])].flatMap((one) => secretPlaces({ HOME: one }))
    return {
      close: (argv) => searchCommand(argv, places),
      closeWriter: (argv, folder) => writingCommand(argv, folder, places),
      isClosed: (path) => whyNotRead(path, places) !== undefined
    }
  })

export const layerIsolation = (own: string, rule = ruleOf) =>
  Layer.effect(Isolation, Effect.gen(function*() {
    const its = Context.make(Files, yield* Files).pipe(Context.add(Processes, yield* Processes), Context.add(Git, yield* Git))
    return {
      attempt: (where, prints = []) =>
        Effect.gen(function*() {
          const made = yield* (yield* Files).temporaryFolder("mstack-home-")
          const home = where === "own" ? own : made
          const tried = yield* tryRule(home, own, yield* rule(own, home))
          if (tried.broken !== undefined) return tried
          const { plantProduction } = yield* Effect.promise(() => import("../../dsh/isolation/production.ts"))
          const places = yield* plantProduction(own, made).pipe(Effect.catchTag("Refused", ({ says }) => Effect.fail(new Unavailable({ needs: "closed.yaml", says }))))
          const ofPlaces = yield* rule(own, made)
          return { ...tried, open: [...tried.open, ...yield* tryPlaces(made, places, prints, ofPlaces), ...yield* tryScan(ofPlaces)] }
        }).pipe(Effect.scoped, Effect.provideContext(its))
    }
  }))
