import { Effect } from "effect"
import { homedir } from "node:os"
import { join } from "node:path"
import type { ChatTool } from "../../core/program/caller.ts"
import { Place } from "../../core/program/place.ts"
import { releasesFromChat } from "../../core/releases/sending.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files } from "../../core/services/platform.ts"
import { secretPlaces } from "../../dsh/isolation/denied.ts"
import { add, takeOut } from "./json-text.ts"

// What the chat of a controller may run, in a project whose releases the owner approves there.
// It is written in the folder of that chat, so no other chat of the owner has it.

/** The programs that the controller may run in its shell. */
export const controllerRuns = [
  "init", "inbox", "request", "answer", "progress", "status", "wait", "board", "record get", "guide", "brief", "controller", "serve", "send", "pending", "account", "product reply", "product close", "release approve", "session show"
] as const

/** A product is tried in a browser of the application, that needs no shell. */
const browsers = ["mcp__Claude_Browser", "mcp__claude-in-chrome"]

/** What the chat would have open if somebody told its model to read it. The rest of the folders of the two applications is of them. */
export const closedToChat = (env: Readonly<Record<string, string | undefined>>) => {
  const home = env["HOME"] ?? homedir()
  const own: Readonly<Record<string, string>> = { ".claude": ".credentials.json", ".codex": "auth.json" }
  return secretPlaces(env).map(({ kind, path }) => {
    const its = Object.keys(own).find((name) => path === join(home, name) || path.endsWith(`/${name}`))
    return its === undefined ? { path, isFolder: kind === "folder" } : { path: join(path, own[its]!), isFolder: false }
  })
}
type Closed = ReturnType<typeof closedToChat>

export interface Limits {
  readonly file: string
  /** Each thing that is written in it, as that application writes it. */
  readonly adds: ReadonlyArray<string>
  /** What the owner wrote there before, that lets the chat do more. It is his, so it stays. */
  readonly keeps: ReadonlyArray<string>
  readonly content: string
}

// ---------------------------------------------------------------- Claude Code

const claudeRules = (closed: Closed) => ({
  allow: [
    ...controllerRuns.map((one) => `Bash(mstack ${one} *)`),
    // How the words of the owner go on standard input
    "Bash(echo *)",
    "Bash(printf *)",
    ...browsers,
    "Edit(/owner-style.md)"
  ],
  deny: [
    "Bash(git push *)",
    "Bash(git * push *)",
    ...["keys", "credentials"].map((one) => `Bash(*.mstack/${one}*)`),
    ...closed.flatMap(({ isFolder, path }) => [`Read(/${path}${isFolder ? "/**" : ""})`, `Edit(/${path}${isFolder ? "/**" : ""})`])
  ]
})

interface Settings {
  readonly permissions?: { readonly defaultMode?: unknown; readonly allow?: ReadonlyArray<unknown>; readonly deny?: ReadonlyArray<unknown> }
}
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && !Array.isArray(value)

/** Undefined: it is not as the application reads it, so nobody knows how to add to it. */
const settingsIn = (text: string): Settings | undefined => {
  try {
    const all: unknown = JSON.parse(text)
    if (!isObject(all)) return undefined
    const its = all["permissions"]
    if (its === undefined) return all
    return isObject(its) && ["allow", "deny"].every((key) => its[key] === undefined || Array.isArray(its[key])) ? all : undefined
  } catch {
    return undefined
  }
}

/** Everything that is not allowed is refused, and not asked: a question that he answers without reading is no wall. */
const mode = "dontAsk"

export const claudeLimits = (file: string, now: string | undefined, closed: Closed): Limits | undefined => {
  let text = now === undefined || now.trim() === "" ? "{}\n" : now
  const before = settingsIn(text)
  if (before === undefined) return undefined
  const rules = claudeRules(closed)
  const adds: Array<string> = []
  if (before.permissions === undefined) text = add(text, [], {}, "permissions")
  if (before.permissions?.defaultMode !== mode) {
    text = add(takeOut(text, ["permissions", "defaultMode"]), ["permissions"], mode, "defaultMode")
    adds.push(`defaultMode: ${mode}`)
  }
  for (const list of ["allow", "deny"] as const) {
    const had = before.permissions?.[list]
    if (had === undefined) text = add(text, ["permissions"], [], list)
    for (const rule of rules[list].filter((one) => had?.includes(one) !== true)) {
      text = add(text, ["permissions", list], rule)
      adds.push(`${list}: ${rule}`)
    }
  }
  const keeps = (before.permissions?.allow ?? []).filter((one) => !rules.allow.includes(String(one))).map(String)
  return { file, adds, keeps, content: text }
}

// ---------------------------------------------------------------- Codex

const mark = "# Written by `mstack controller here --narrow`"
const quoted = (text: string) => JSON.stringify(text)

/** What reaches out of this computer, or runs something else that does. A rule of Codex knows only how a command begins. */
const never = ["git", "ssh", "scp", "rsync", "curl", "wget", "nc", "sudo", "security", "osascript", "open"]

const codexRules = () =>
  [
    mark,
    ...controllerRuns.map((one) => `prefix_rule(pattern=[${["mstack", ...one.split(" ")].map(quoted).join(", ")}], decision="allow")`),
    ...never.map((one) => `prefix_rule(pattern=[${quoted(one)}], decision="forbidden", justification="This chat runs only what mstack needs")`),
    ""
  ].join("\n")

/** Its sandbox is what closes the files: a rule cannot say which ones. What the rules allow runs outside of it. */
const codexConfig = (closed: Closed, writable: ReadonlyArray<string>) =>
  [
    mark,
    `approval_policy = "never"`,
    `default_permissions = "mstack-controller"`,
    "",
    "[permissions.mstack-controller]",
    `extends = ":workspace"`,
    "",
    "[permissions.mstack-controller.filesystem]",
    ...new Set(writable.map((path) => `${quoted(path)} = "write"`)),
    ...new Set(closed.map(({ path }) => `${quoted(path)} = "deny"`)),
    ""
  ].join("\n")

/** What the refusal `sandbox-cannot-write` told him to put there, and nothing else. The new one opens the same folders. */
const isOfRegister = (text: string) =>
  text.replace(/^\s*(\[sandbox_workspace_write\]|writable_roots\s*=\s*\[[^\]]*\]|network_access\s*=\s*(true|false))\s*$/gm, "").trim() === ""

export const codexLimits = (folder: string, now: { readonly rules: string | undefined; readonly config: string | undefined }, closed: Closed, writable: ReadonlyArray<string>): ReadonlyArray<Limits | string> => {
  const [rules, config] = [codexRules(), codexConfig(closed, writable)]
  const one = (file: string, was: string | undefined, content: string): Limits | string => {
    const isOurs = was === undefined || was.startsWith(mark) || isOfRegister(was)
    if (!isOurs) return file
    return { file, adds: was === content ? [] : content.split("\n").filter((line) => line !== "" && line !== mark), keeps: [], content }
  }
  return [one(join(folder, ".codex", "rules", "mstack.rules"), now.rules, rules), one(join(folder, ".codex", "config.toml"), now.config, config)]
}

// ---------------------------------------------------------------- both

const notOurs = (file: string) =>
  new Unavailable({ needs: file, says: "it has settings of the owner, or is not as its application writes it, so mstack does not change it. He puts them in another file or corrects it, and repeats this" })

/** What would be written in the folder of this chat. Nothing, when none of its projects releases from it. */
export const limitsOf = Effect.fnUntraced(function*(tool: ChatTool, names: ReadonlyArray<string>) {
  if ((yield* Effect.filter(names, releasesFromChat)).length === 0) return []
  const place = yield* Place
  const files = yield* Files
  const folder = (yield* place.controller)?.folder ?? place.folder
  const closed = yield* Effect.try({ try: () => closedToChat(place.env), catch: () => new Unavailable({ needs: "~/.mstack", says: "its lists of what is closed cannot be read" }) })
  if (tool === "claude") {
    const file = join(folder, ".claude", "settings.json")
    return [claudeLimits(file, yield* files.readIfThere(file), closed) ?? (yield* notOurs(file))]
  }
  const writable = [place.mstackHome, ...(yield* place.projects).filter(({ host, name }) => host === null && names.includes(name)).map(({ path }) => join(path, ".mstack"))]
  const [rules, config] = yield* Effect.all([files.readIfThere(join(folder, ".codex", "rules", "mstack.rules")), files.readIfThere(join(folder, ".codex", "config.toml"))])
  return yield* Effect.forEach(codexLimits(folder, { rules, config }, closed, writable), (one) => (typeof one === "string" ? notOurs(one) : Effect.succeed(one)))
})

export const writeLimits = Effect.fnUntraced(function*(all: ReadonlyArray<Limits>) {
  const files = yield* Files
  yield* Effect.forEach(all.filter(({ adds }) => adds.length > 0), ({ content, file }) => files.write(file, content, 0o600), { discard: true })
})
