import { Console, Context, Effect, Layer, Stream } from "effect"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { Caller } from "../../../core/program/caller.ts"
import type { Call } from "../../../core/program/contract.ts"
import { findPlace } from "../../../core/program/find-place.ts"
import { Place } from "../../../core/program/place.ts"
import type { Uuid } from "../../../core/schema/ids.ts"
import { printYaml } from "../../../core/schema/codec.ts"
import { Stores } from "../../../core/services/store.ts"
import { layerStores } from "../../../core/state/index.ts"
import { ownerText } from "../../../owner-text/index.ts"
import { layerSystem } from "../../../platform/layer.ts"
import { layerMac, Mac } from "../../../platform/macos/fixtures/mac.ts"
import setup from "../../setup.ts"
import { Installed } from "../installed.ts"
import { Isolation } from "../isolation.ts"
import type { Tried } from "../isolation.ts"
import type { Row } from "../look.ts"
import { storeOf } from "../copies.ts"
import { ToStart } from "../services.ts"

// A computer with a home of its own, a launchd that only writes down, an npm that changes a link, and the projects that a
// test asks for. The files, the stores and the programs are real.

export const closed: Tried = { open: [], broken: undefined, writer: true }

export interface ComputerOptions {
  readonly projects?: ReadonlyArray<string>
  /** The versions whose dsh gives no sign of life. */
  readonly broken?: ReadonlyArray<string>
  /** Each release that comes brings the stores to a version of its own, and the ones of before do not open them then. */
  readonly changesStores?: boolean
  readonly nodeVersion?: string
}

/** The version of the stores of each release that changes them. */
const storesOf: Readonly<Record<string, number>> = { "2.1.0": 99, "2.2.0": 100 }

const script = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `#!/bin/sh\n${text}\n`)
  chmodSync(path, 0o755)
}

/** All the files below a folder, with their mode and what they have. */
export const everything = (folder: string): Readonly<Record<string, string>> =>
  Object.fromEntries((readdirSync(folder, { recursive: true, withFileTypes: true })).map((one) => {
    const path = join(one.parentPath, one.name)
    const mode = (lstatSync(path).mode & 0o777).toString(8)
    return [relative(folder, path), one.isDirectory() ? `folder ${mode}` : one.isSymbolicLink() ? `link ${readlinkSync(path)}` : `${mode} ${readFileSync(path, "utf8")}`]
  }))

export const makeComputer = Effect.fnUntraced(function*({ broken = [], changesStores = false, nodeVersion = "26.13.1", projects = ["facturas"] }: ComputerOptions = {}) {
  const root = realpathSync(yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "mstack a computer "))),
    (folder) => Effect.sync(() => rmSync(folder, { recursive: true, force: true }))
  ))
  const home = join(root, "home")
  const mstackHome = join(home, ".mstack")
  const bin = join(root, "bin")
  mkdirSync(home)

  const releaseOf = (version: string, at = join(root, "releases", version)) => {
    return { version, root: at, program: join(at, "dist", "mstack.mjs") }
  }
  /** One is in the disk: npm has to find it. */
  const makeRelease = (version: string) => {
    const release = releaseOf(version)
    script(release.program, "exit 0")
    writeFileSync(join(release.root, "package.json"), JSON.stringify({ name: "mstack", version }))
    // Even a copy packed from the npx cache installs at the prefix.
    writeFileSync(join(release.root, "installed"), release.root + "\n")
    return release
  }
  const link = `/bin/ln -sfn "$to/dist/mstack.mjs" '${bin}/mstack'`
  script(join(bin, "npm"), `echo "$@" >> '${root}/npm.log'
case "$1" in
  --version) echo 12.0.0 ;;
  pack) /bin/cat "$2/installed" > "$4/mstack.tgz" ;;
  install)
    if [ -x '${root}/on-install' ]; then '${root}/on-install' || exit $?; fi
    read -r to < "$3"; ${link} ;;
esac`)
  script(join(bin, "node"), `echo v${nodeVersion}`)
  script(join(bin, "git"), "echo git version 2.50.1")
  for (const version of ["2.0.0", "2.1.0", "2.2.0"]) makeRelease(version)
  const first = releaseOf("2.0.0")
  script(join(root, "first"), `to='${first.root}'; ${link}`)
  execFileSync(join(root, "first"))

  const known = projects.map((name) => ({ name, path: join(root, "projects", name), host: null, controller: null }))
  for (const { path } of known) {
    mkdirSync(join(path, ".mstack", "state"), { recursive: true })
    yield* Effect.flatMap(Stores, (stores) => stores.open(path)).pipe(Effect.scoped, Effect.provide(layerStores.pipe(Layer.provide(layerSystem))))
  }
  mkdirSync(mstackHome, { mode: 0o700 })
  writeFileSync(join(mstackHome, "projects.yaml"), printYaml({ format: "2.0", projects: known }))

  /** How many times a project that was asked to end is still at work when somebody looks. */
  const turns = { left: 0, onStop: () => {} }
  const storesOfNext = (version: string) => Layer.succeed(Stores, {
    open: (path: string) =>
      Effect.sync(() => {
        const db = new DatabaseSync(storeOf(path), { timeout: 2000 })
        db.exec(`create table if not exists of_the_next_one (a integer) strict; pragma user_version = ${storesOf[version]}`)
        db.close()
      })
  } as unknown as Stores["Service"])
  const isolation = { tried: closed, homes: [] as Array<string>, prints: [] as ReadonlyArray<string> }
  /** launchd reads the file once, and goes on without it. */
  const hasRead = new Map<string, string>()
  const textOf = (plist: string) => {
    if (existsSync(plist)) hasRead.set(plist, readFileSync(plist, "utf8"))
    return hasRead.get(plist) ?? ""
  }
  const argsIn = (plist: string) => [...textOf(plist).matchAll(/<string>([^<]*)<\/string>/g)].map(([, one]) => one!)
  const projectIn = (plist: string) => known.find(({ path }) => argsIn(plist).includes(path))

  const layerOfMac = Layer.effectDiscard(Effect.gen(function*() {
    const mac = yield* Mac
    // The `supervise` of this computer: it looks at what is wanted, and its dsh writes that it is there
    const wantsToEnd = (plist: string) => {
      const project = projectIn(plist)
      const wanted = project === undefined ? undefined : join(project.path, ".mstack", "host", "wanted")
      return wanted !== undefined && existsSync(wanted) && readFileSync(wanted, "utf8").trim() === "stop"
    }
    mac.goesOn = (plist) => {
      if (projectIn(plist) === undefined || !wantsToEnd(plist)) return true
      turns.onStop()
      return turns.left-- > 0
    }
    mac.onStart = (plist) => {
      const project = projectIn(plist)
      if (project === undefined || wantsToEnd(plist) || !existsSync(storeOf(project.path))) return
      if (broken.some((version) => argsIn(plist).includes(releaseOf(version).program))) return
      const db = new DatabaseSync(storeOf(project.path), { timeout: 2000 })
      const { user_version: version } = db.prepare("pragma user_version").get() as { readonly user_version: number }
      const [, last] = Object.entries(storesOf).find(([one]) => argsIn(plist).includes(releaseOf(one).program)) ?? [undefined, 98]
      if (version > last) return db.close()
      db.prepare("insert or replace into service (name, pid, pid_started_at, seen_at) values ('dsh', 1, 'now', ?)").run(new Date().toISOString())
      db.close()
    }
  })).pipe(Layer.provideMerge(layerMac(home)))

  const mac = yield* Layer.build(layerOfMac)
  /** What was said before the end, and whether launchd had been asked for something by then. */
  const said: Array<{ readonly text: string; readonly asked: number }> = []
  const heard: Console.Console = Object.assign(Object.create(console) as Console.Console, {
    error: (text: string) => void said.push({ text, asked: Context.get(mac, Mac).asked.length })
  })
  const env = { HOME: home, PATH: bin, LANG: "en_US.UTF-8" }

  /** `mstack setup`, of one release and from one folder. */
  const run = (
    flags: { readonly install?: true; readonly upgrade?: true; readonly remove?: true } = {},
    { caller = { _tag: "Owner", inputIsTerminal: true }, folder = known[0]?.path ?? home, given = {}, node = join(bin, "node"), path = bin, project, releaseRoot, version = "2.0.0" }: {
      readonly caller?: Caller
      readonly folder?: string
      /** More of what it takes. */
      readonly given?: object
      /** The Node that runs it. */
      readonly node?: string
      /** The PATH of who calls. */
      readonly path?: string
      readonly project?: string
      readonly releaseRoot?: string
      readonly version?: string
    } = {}
  ) => {
    const call: Call = { caller, requestId: randomUUID() as Uuid }
    const layer = (changesStores && version !== first.version ? storesOfNext(version) : layerStores).pipe(
      Layer.provideMerge(Layer.mergeAll(
        Layer.succeedContext(mac),
        layerSystem,
        ownerText("es"),
        Layer.succeed(Installed, { release: releaseOf(version, releaseRoot), nodeVersion, node }),
        Layer.succeed(Isolation, {
          attempt: (where, prints = []) =>
            Effect.sync(() => {
              isolation.homes.push(where)
              isolation.prints = prints
              return isolation.tried
            })
        })
      )),
      Layer.provideMerge(Layer.effect(Place, findPlace({ folder, project, env: { ...env, PATH: path } })))
    )
    return Stream.runCollect(setup.run("only", { ...flags, ...given }, call) as Stream.Stream<Row, any, any>).pipe(
      Effect.provide(layer),
      Effect.provideService(ToStart, "1 second"),
      Effect.provideService(Console.Console, heard)
    ) as unknown as Effect.Effect<ReadonlyArray<Row>, { readonly _tag: string; readonly message: string; readonly rule?: string }>
  }

  /** What a computer has in its disk, that is all that a `setup` that was killed leaves. */
  const ofDisk = [mstackHome, ...known.map(({ path }) => join(path, ".mstack"))]
  return {
    root,
    disk: {
      keep: () => ofDisk.forEach((folder, at) => cpSync(folder, join(root, "disk", `${at}`), { recursive: true })),
      isKept: () => existsSync(join(root, "disk")),
      giveBack: () =>
        ofDisk.forEach((folder, at) => {
          rmSync(folder, { recursive: true })
          cpSync(join(root, "disk", `${at}`), folder, { recursive: true })
        })
    },
    home,
    mstackHome,
    bin,
    known,
    isolation,
    turns,
    said,
    env,
    run,
    mac: yield* Effect.provideContext(Mac, mac),
    releaseOf,
    put: (path: string, text: string, mode = 0o600) => {
      mkdirSync(dirname(join(home, path)), { recursive: true })
      writeFileSync(join(home, path), text)
      chmodSync(join(home, path), mode)
    },
    read: (path: string) => readFileSync(join(home, path), "utf8"),
    npm: () => existsSync(join(root, "npm.log")) ? readFileSync(join(root, "npm.log"), "utf8").trim().split("\n") : [],
    /** Asks for the `mstack` of the PATH, as a hook does. */
    linked: () => readlinkSync(join(bin, "mstack")),
    wantedFile: (at: number) => join(known[at]!.path, ".mstack", "host", "wanted"),
    /** What the file says. Without one, the project runs. */
    wanted: (at: number) => {
      const file = join(known[at]!.path, ".mstack", "host", "wanted")
      return existsSync(file) ? readFileSync(file, "utf8").trim() : "run"
    },
    /** What npm does first when it installs. */
    onInstall: (text: string) => script(join(root, "on-install"), `PATH=/usr/bin:/bin\n${text}`)
  }
})

export type Computer = Effect.Success<ReturnType<typeof makeComputer>>
export const of = (rows: ReadonlyArray<Row>, what: string) => rows.filter((row) => row.what.includes(what))
