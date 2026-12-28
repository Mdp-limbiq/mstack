import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

// The folder of a trial, that has everything: a home with its own `~/.mstack`, a controller for each application, what
// waits for each one, and the log of what happened.

export type Tool = "claude" | "codex"
export const isTool = (text: string | undefined): text is Tool => text === "claude" || text === "codex"

/** Something that waits, as the inbox of a project would have it. */
export interface Waiting {
  readonly seq: number
  readonly wakes: boolean
  readonly at: string
  readonly shown: boolean
}

export interface Line {
  readonly at: string
  readonly what: string
  readonly [more: string]: unknown
}

export const write = (path: string, content: string, mode = 0o644) => {
  mkdirSync(dirname(path), { recursive: true })
  const beside = `${path}.${process.pid}`
  writeFileSync(beside, content, { mode })
  renameSync(beside, path)
}

export const trialAt = (root: string) => {
  const waits = (project: string) => join(root, "waits", `${project}.json`)
  const logs = [root, join(root, "claude chat"), join(root, "codex chat")].map((folder) => join(folder, "log.ndjson"))
  const linesOf = (log: string) =>
    existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Line) : []
  return {
    root,
    home: join(root, "home"),
    bin: join(root, "bin"),
    mstack: join(root, "bin", "mstack"),
    word: join(root, "word"),
    given: join(root, "given"),
    saved: join(root, "saved"),
    socket: join(root, "socket.json"),
    /** What the hook that wakes by itself did. */
    rewake: join(root, "rewake"),
    /** While it is there, the chat that writes is the one of the trial. */
    registers: join(root, "registers"),
    controller: (tool: Tool) => join(root, `${tool} chat`),
    project: (tool: Tool) => join(root, `trial-${tool}`),
    waiting: (project: string): ReadonlyArray<Waiting> => existsSync(waits(project)) ? JSON.parse(readFileSync(waits(project), "utf8")) : [],
    keepWaiting: (project: string, all: ReadonlyArray<Waiting>) => write(waits(project), JSON.stringify(all)),
    /** In the folder of the chat when it is all that a sandbox lets it write. */
    note: (what: string, more: object = {}) => {
      const line = `${JSON.stringify({ at: new Date().toISOString(), what, ...more })}\n`
      try {
        appendFileSync(logs[0]!, line)
      } catch {
        appendFileSync(join(process.cwd(), "log.ndjson"), line)
      }
    },
    lines: (): ReadonlyArray<Line> => logs.flatMap(linesOf).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)),
    givenFiles: () => existsSync(join(root, "given")) ? readdirSync(join(root, "given")).filter((name) => name.endsWith(".json")).sort() : []
  }
}
export type Trial = ReturnType<typeof trialAt>
