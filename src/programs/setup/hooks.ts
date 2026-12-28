import { Effect } from "effect"
import { dirname, join } from "node:path"
import { Place } from "../../core/program/place.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files } from "../../core/services/platform.ts"
import { claudeFolder, hookEntries } from "../../notifier/hook-files.ts"
import { hasOurs, whyNotHooks, withOurs, withoutOurs } from "./codex-hooks.ts"
import { hasFolder, removeIfEmpty } from "./folders.ts"
import { changeReceipt, noteFolders, readReceipt } from "./receipt.ts"
import type { OwnerFile } from "./receipt.ts"

// The hooks of the owner's chat, in each application that this computer has.

/** A file that `--install` would write. */
export interface FileToWrite {
  readonly path: string
  readonly content: string
}

export type HooksNow =
  /** The application was never opened here. */
  | { readonly _tag: "NoApplication" }
  | { readonly _tag: "There"; readonly at: string }
  | { readonly _tag: "Missing"; readonly at: string; readonly writes: ReadonlyArray<FileToWrite> }
  /** It is of somebody else, or nobody understands it. It is not touched. */
  | { readonly _tag: "NotOurs"; readonly at: string; readonly why: string }

const homeOf = (variable: string, folder: string) =>
  Effect.map(Place, ({ env, mstackHome }) => env[variable] || join(dirname(mstackHome), folder))

// ---------------------------------------------------------------- Claude Code

const claudeAt = Effect.map(homeOf("CLAUDE_CONFIG_DIR", ".claude"), (home) => ({ home, at: join(home, "skills", "mstack") }))

const isOurFolder = Effect.fnUntraced(function*(at: string) {
  const text = yield* (yield* Files).readIfThere(join(at, ".claude-plugin", "plugin.json"))
  try {
    return (JSON.parse(text ?? "null") as { readonly name?: unknown } | null)?.name === "mstack"
  } catch {
    return false
  }
})

export const claudeNow = Effect.gen(function*() {
  const files = yield* Files
  const { at, home } = yield* claudeAt
  if (!(yield* hasFolder(home))) return { _tag: "NoApplication" } satisfies HooksNow as HooksNow
  if ((yield* files.info(at)) !== undefined && !(yield* isOurFolder(at))) {
    return { _tag: "NotOurs", at, why: "it has something that mstack did not write" } satisfies HooksNow
  }
  const all = Object.entries(claudeFolder()).map(([path, content]) => ({ path: join(at, path), content }))
  const writes = yield* Effect.filter(all, ({ content, path }) => Effect.map(files.readIfThere(path), (now) => now !== content))
  return writes.length === 0 ? { _tag: "There", at } satisfies HooksNow : { _tag: "Missing", at, writes } satisfies HooksNow
})

const removeClaude = Effect.gen(function*() {
  const files = yield* Files
  const at = (yield* readReceipt)?.claude ?? (yield* claudeAt).at
  if (!(yield* isOurFolder(at))) return undefined
  // Only what mstack wrote in it
  const its = Object.keys(claudeFolder())
  yield* Effect.forEach(its, (path) => files.remove(join(at, path)), { discard: true })
  yield* Effect.forEach([...its.map((path) => join(at, dirname(path))), at], removeIfEmpty, { discard: true })
  return at
})

// ---------------------------------------------------------------- Codex

const codexAt = Effect.map(homeOf("CODEX_HOME", ".codex"), (home) => ({ home, at: join(home, "hooks.json") }))
const newCodexFile = `${JSON.stringify({ hooks: hookEntries("codex") }, null, 2)}\n`

export const codexNow = Effect.gen(function*() {
  const { at, home } = yield* codexAt
  if (!(yield* hasFolder(home))) return { _tag: "NoApplication" } satisfies HooksNow as HooksNow
  const text = yield* (yield* Files).readIfThere(at)
  if (text === undefined) return { _tag: "Missing", at, writes: [{ path: at, content: newCodexFile }] } satisfies HooksNow
  const why = whyNotHooks(text)
  if (why !== undefined) return { _tag: "NotOurs", at, why } satisfies HooksNow
  return hasOurs(text) ? { _tag: "There", at } satisfies HooksNow : { _tag: "Missing", at, writes: [{ path: at, content: withOurs(text) }] } satisfies HooksNow
})

/** With the mode that it has, and through a link: some keep these files in a repository. */
const writeOver = Effect.fnUntraced(function*(path: string, content: string) {
  const files = yield* Files
  const info = yield* files.real(path).pipe(Effect.flatMap(files.info), Effect.orElseSucceed(() => undefined))
  yield* files.write(path, content, info === undefined ? 0o600 : info.mode & 0o777)
})

/** The file of the owner without mstack, or null when they have none. `kept`: how it was, and how mstack left it. */
const beforeOurs = (now: string, kept: OwnerFile | undefined): string | null => {
  if (now === kept?.written) return kept.before
  const without = withoutOurs(now, kept === undefined ? undefined : kept.before)
  return kept?.before === null && without.replace(/\s/g, "") === "{}" ? null : without
}

const removeCodex = Effect.gen(function*() {
  const files = yield* Files
  const kept = (yield* readReceipt)?.codex ?? undefined
  const at = kept?.path ?? (yield* codexAt).at
  const text = yield* files.readIfThere(at)
  if (text === undefined || text === kept?.before) return undefined
  const why = whyNotHooks(text)
  // Somebody's file that mstack never wrote in, whatever it is
  if (why !== undefined && kept === undefined && !text.includes("--tool codex")) return undefined
  if (why !== undefined) return yield* new Unavailable({ needs: at, says: `${why}, so mstack does not take its hooks out. Correct it and repeat this` })
  const before = beforeOurs(text, kept)
  if (before === text) return undefined
  yield* before === null ? files.remove(at) : writeOver(at, before)
  return at
})

// ---------------------------------------------------------------- both

export const tools = ["claude", "codex"] as const
export type Tool = (typeof tools)[number]
export const hooksNow = { claude: claudeNow, codex: codexNow } as const

/** Writes what `now` says. What was there is in the receipt before it is changed. */
export const writeHooks = Effect.fnUntraced(function*(tool: Tool, { at, writes }: Extract<HooksNow, { readonly _tag: "Missing" }>) {
  const files = yield* Files
  if (tool === "claude") {
    yield* noteFolders(dirname(at))
    yield* changeReceipt((receipt) => ({ ...receipt, claude: at }))
    yield* Effect.forEach(writes, ({ content, path }) => files.write(path, content, 0o644), { discard: true })
    return
  }
  const now = yield* files.readIfThere(at)
  const written = writes[0]!.content
  yield* changeReceipt((receipt) => {
    const kept = receipt.codex?.path === at ? receipt.codex : undefined
    return { ...receipt, codex: { path: at, before: now === undefined ? null : beforeOurs(now, kept), written } }
  })
  yield* writeOver(at, written)
})

/** Gives where it was, or undefined when there was nothing of mstack. */
export const removeHooks = Effect.fnUntraced(function*(tool: Tool) {
  const at = yield* tool === "claude" ? removeClaude : removeCodex
  if ((yield* readReceipt) !== undefined) yield* changeReceipt((receipt) => ({ ...receipt, [tool]: null }))
  return at
})
