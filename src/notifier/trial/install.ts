import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { claudeFolder, hookEntries } from "../hook-files.ts"
import { write } from "./folder.ts"
import type { Tool, Trial } from "./folder.ts"

// The hooks of a trial, put where `setup` will put the real ones, and taken out again. What was there is kept byte for
// byte, and comes back. A file of the owner is written in its place and never replaced by another one: so a link stays a
// link, and its mode, its other names and what else the system keeps of it do not change.

export interface Homes {
  readonly claude: string
  readonly codex: string
}

/** `home`: where `setup` installs the hooks. `folder`: in the folder of the chat, for when that one does not work. */
export type Where = "home" | "folder"

interface Change {
  readonly path: string
  readonly content: string
}

/** Text, when that is all that it is. Another thing would not come back the same. */
const textOf = (path: string): string => {
  const bytes = readFileSync(path)
  const text = bytes.toString("utf8")
  if (!Buffer.from(text).equals(bytes)) throw new Error(`${path} is not all UTF-8, so it would not come back as it is`)
  return text
}
const textNow = (path: string): string | null => existsSync(path) ? textOf(path) : null

const put = (path: string, content: string) => existsSync(path) ? writeFileSync(path, content) : write(path, content)

const quote = (path: string) => `"${path}"`

type Hooks = Readonly<Record<string, ReadonlyArray<unknown>>>

/** The entries go after the ones that are there. */
const added = (path: string, entries: Hooks): Change => {
  const before = existsSync(path) ? JSON.parse(textOf(path)) as { readonly hooks?: Hooks } : {}
  const hooks = { ...before.hooks }
  for (const [event, groups] of Object.entries(entries)) hooks[event] = [...hooks[event] ?? [], ...groups]
  return { path, content: `${JSON.stringify({ ...before, hooks }, null, 2)}\n` }
}

export const changesOf = (trial: Trial, homes: Homes, tool: Tool, where: Where): ReadonlyArray<Change> => {
  const mstack = quote(trial.mstack)
  if (where === "folder") {
    const file = tool === "claude" ? ".claude/settings.local.json" : ".codex/hooks.json"
    return [added(join(trial.controller(tool), file), hookEntries(tool, mstack))]
  }
  if (tool === "codex") return [added(join(homes.codex, "hooks.json"), hookEntries("codex", mstack))]
  const folder = join(homes.claude, "skills", "mstack")
  return Object.entries(claudeFolder(mstack)).map(([path, content]) => ({ path: join(folder, path), content }))
}

interface Saved extends Change {
  /** What was there, or null when there was no file. */
  readonly before: string | null
  /** The folders that did not exist, the deepest first. */
  readonly made: ReadonlyArray<string>
}

const savedAt = (trial: Trial, tool: Tool, where: Where) => join(trial.saved, `${tool}-${where}.json`)

const foldersToMake = (path: string): ReadonlyArray<string> => {
  if (!existsSync(path) && lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
    throw new Error(`${path} is a link to something that is not there`)
  }
  const folder = dirname(path)
  return existsSync(folder) ? [] : [folder, ...foldersToMake(folder)]
}

export const install = (trial: Trial, homes: Homes, tool: Tool, where: Where): void => {
  const saved = savedAt(trial, tool, where)
  if (existsSync(saved)) throw new Error("they are installed already")
  const folder = join(homes.claude, "skills", "mstack")
  if (tool === "claude" && where === "home" && existsSync(folder)) throw new Error(`${folder} is there already, and it is not of this trial`)
  const all = changesOf(trial, homes, tool, where).map((one): Saved => ({
    ...one,
    before: textNow(one.path),
    made: foldersToMake(one.path)
  }))
  for (const { before, path } of all) if (before !== null) accessSync(path, constants.W_OK)
  // First what brings it back
  write(saved, JSON.stringify(all), 0o600)
  for (const { content, path } of all) put(path, content)
}

/** Refuses when somebody wrote in the file since: their change is worth more than this order. */
export const uninstall = (trial: Trial, tool: Tool, where: Where): void => {
  const saved = savedAt(trial, tool, where)
  if (!existsSync(saved)) throw new Error("they are not installed")
  const all = JSON.parse(readFileSync(saved, "utf8")) as ReadonlyArray<Saved>
  for (const { before, content, path } of all) {
    const now = textNow(path)
    // As it was: somebody took it out by hand, or it was never written
    if (now !== content && now !== before) {
      throw new Error(`${path} changed since. Take out of it the entries with ${trial.mstack} by hand, and delete ${saved}`)
    }
  }
  for (const { before, path } of all) {
    if (before === null) rmSync(path, { force: true })
    else put(path, before)
  }
  const folders = new Set(all.flatMap(({ made }) => made))
  for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
    if (existsSync(folder) && readdirSync(folder).length === 0) rmdirSync(folder)
  }
  rmSync(saved)
}
