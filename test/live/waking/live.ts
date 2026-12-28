import { spawn } from "node:child_process"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { printYaml } from "../../../src/core/schema/codec.ts"
import { version } from "../../../src/core/program/version.ts"
import { trialAt, write } from "../../../src/notifier/trial/folder.ts"
import type { Line, Tool, Trial } from "../../../src/notifier/trial/folder.ts"
import { changesOf, install, uninstall } from "../../../src/notifier/trial/install.ts"
import type { Homes } from "../../../src/notifier/trial/install.ts"
import { log, make, say } from "../../../src/notifier/trial/steps.ts"

// What every trial of the waking does: it makes the folder of the trial and puts the hooks, starts the notifier, says what
// a person has to do, looks at what the application did, and leaves everything as it was.

/** Of the time that passes. The test of this folder has shorter ones. */
export interface Times {
  /** What a trial leaves in peace. */
  readonly minute: number
  /** What it waits for something that has to come. */
  readonly limit: number
}
const real: Times = { minute: 60_000, limit: 60_000 }

/** The person, with the application in front. */
export interface Person {
  readonly told: (what: string) => void
  /** Until the person says that it is done. */
  readonly did: () => Promise<void>
}

export interface Result {
  readonly isGood: boolean
  readonly lines: ReadonlyArray<string>
}

export interface Given {
  readonly homes: Homes
  /** Of the person, for the queue of Codex. */
  readonly home: string
  readonly path?: string | undefined
  readonly root: string
  readonly person: Person
  readonly times?: Times
  /** Fails when the person stops the trial. What was there is brought back all the same. */
  readonly stopped?: Promise<never>
}

export interface LiveTrial {
  readonly tool: Tool
  /** It writes the hooks in the home of the person. */
  readonly hasHooks: boolean
  readonly hasNotifier: boolean
  /** Whether the chat of Claude is told to keep a wait running. */
  readonly waits?: boolean
  readonly run: (live: Live) => Promise<Result>
}

const pause = (millis: number) => new Promise<void>((done) => setTimeout(done, millis))
const looksEvery = 200

export const liveOf = (trial: Trial, tool: Tool, { person, times = real }: Pick<Given, "person" | "times">) => {
  /** The first line from `from` on that is so, or nothing when the time ends. */
  const seen = async (isIt: (line: Line) => boolean, { from = 0, minutes = 2 } = {}): Promise<Line | undefined> => {
    const until = Date.now() + minutes * times.limit
    while (true) {
      const found = trial.lines().slice(from).find(isIt)
      if (found !== undefined || Date.now() > until) return found
      await pause(looksEvery)
    }
  }
  return {
    trial,
    tool,
    /** Ends when it is so, or gives false when the time ends. */
    until: async (isSo: () => boolean, minutes = 2) => {
      const limit = Date.now() + minutes * times.limit
      while (!isSo()) {
        if (Date.now() > limit) return false
        await pause(looksEvery)
      }
      return true
    },
    folder: trial.controller(tool),
    /** The one thing that the person has to do now. */
    says: person.told,
    /** The same, when the program cannot see that it was done. */
    asks: async (what: string) => {
      person.told(`${what}\nCuando esté hecho, pulsa Enter aquí.`)
      await person.did()
    },
    now: () => trial.lines().length,
    seen,
    /** Something arrives for the chat. */
    arrives: () => void say(trial, tool, false),
    rests: (minutes: number) => pause(minutes * times.minute),
    /**
     * Ends when the computer slept for that long, and gives for how long. Nothing runs while it sleeps, so the clock jumps.
     * A Mac wakes for some seconds now and then, so the jumps are added, and it is awake when a minute had none.
     */
    sleeps: async (minutes: number, limit: number): Promise<number | undefined> => {
      let [last, slept] = [Date.now(), 0]
      let jumped = last
      for (const until = last + limit * times.minute; last < until;) {
        await pause(looksEvery)
        const passed = Date.now() - last
        last += passed
        if (passed > looksEvery + times.minute / 2) {
          slept += passed
          jumped = last
        }
        if (slept >= minutes * times.minute && last - jumped >= times.minute) return Math.round(slept / times.minute)
      }
      return undefined
    },
    /** What the hooks were given, in its order. */
    given: () => trial.givenFiles().map((name) => JSON.parse(readFileSync(join(trial.given, name), "utf8")) as Readonly<Record<string, any>>)
  }
}
export type Live = ReturnType<typeof liveOf>

/** The chat has another in its place, so its wait ends and says that there is nothing to do. What else it was running ends too. */
const endWaits = async (trial: Trial, live: Live) => {
  rmSync(trial.registers, { force: true })
  write(join(live.folder, "controller.yaml"), printYaml({ format: "2.0", project: trial.project(live.tool), host: null, chat: { tool: live.tool, id: "the trial ended", registered_at: new Date().toISOString() } }))
  const count = (what: string) => trial.lines().filter((line) => line.what === what && line["args"] !== "notifier").length
  await live.until(() => count("ends") >= count("starts"), 0.5)
}

const startNotifier = (trial: Trial) => {
  const child = spawn(trial.mstack, ["notifier"], { cwd: trial.root, env: { ...process.env, MSTACK_CALLER: "service" }, stdio: "ignore" })
  const ended = new Promise<void>((done) => child.on("exit", () => done()))
  return async () => {
    child.kill("SIGTERM")
    await ended
  }
}

/** Brings back what was there, also what another run left when it was killed. */
export const undo = (root: string) => {
  const trial = trialAt(root)
  for (const tool of ["claude", "codex"] as const) {
    if (existsSync(join(trial.saved, `${tool}-home.json`))) uninstall(trial, tool, "home")
  }
  // Only what a trial made
  if (existsSync(trial.word) && existsSync(trial.mstack)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

/** What would be written outside of the folder of the trial. */
export const writesOf = ({ hasHooks, tool }: LiveTrial, { homes, root }: Pick<Given, "homes" | "root">) =>
  hasHooks ? changesOf(trialAt(root), homes, tool, "home") : []

export const runLive = async (its: LiveTrial, given: Given): Promise<Result> => {
  const { home, homes, path, root } = given
  make(trialAt(root), { home, path, registers: true, waits: its.waits ?? true })
  const trial = trialAt(root)
  const undoes: Array<() => unknown> = []
  try {
    if (its.hasHooks) install(trial, homes, its.tool, "home")
    if (its.hasNotifier) undoes.push(startNotifier(trial))
    const live = liveOf(trial, its.tool, given)
    undoes.push(() => endWaits(trial, live))
    const { isGood, lines } = await Promise.race([its.run(live), ...(given.stopped === undefined ? [] : [given.stopped])])
    return { isGood, lines: [`mstack ${version}`, ...lines, "", log(trial)] }
  } finally {
    // One that fails does not keep the hooks in the home of the person
    for (const one of undoes.reverse()) await Promise.resolve().then(one).catch(() => {})
    undo(trial.root)
  }
}

export const homesOf = (home = homedir()): Homes => ({
  claude: process.env["CLAUDE_CONFIG_DIR"] ?? join(home, ".claude"),
  codex: process.env["CODEX_HOME"] ?? join(home, ".codex")
})
