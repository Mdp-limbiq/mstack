import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"

/**
 * npm run texts. Hints for a person editing the instructions. Look for literal shell commands in
 * inline, fenced or indented code and known session tools in single backticks. Skip prose, unknown
 * bare names and commands built across lines. Assume the action comes before any flags. Do not
 * check flags or arguments. Treat a bare `open` as a state unless introduced as a call. We cannot
 * tell who a sentence in a shared guide addresses or evaluate template conditions.
 */

const limits = { roles: 1700, work: 1200, templates: 1200 }

const earlier = {
  catalogue: "the instructions now live in roles and guides",
  "{{all}}": "the common instructions are in each role",
  "{{capabilities}}": "the brief no longer inserts catalogue rows",
  "first-touch": "the first edit no longer brings up a catalogue row",
  "docs/spec/": "the old specification is in the history",
  swarm: "the work is split into changes",
  "swarm-lead": "there is no role to join pieces",
  "--swarm": "open no longer takes this option",
  "--into": "open no longer takes this option",
  "ready-to-join": "there is no join step",
  "piece.ready": "there are no piece notifications",
  "open-piece": "submit no longer waits for pieces",
  "research check": "research no longer rechecks quotes",
  "release key": "the owner approves a release in their own words",
  "release code": "the owner approves a release in their own words",
  "Touch ID": "the owner's words approve the release",
  "mstack migrate": "existing projects enter by adoption",
  "merge.with": "merges use the queue",
  review_rounds: "the project no longer sets the review limit",
  after_two_failures: "the role no longer changes model after two failures",
  no_product: "this change field is ignored",
  "not-your-turn": "submit has no such refusal"
}

/** Keep the three swarm terms distinct, and allow a path after a directory name. */
const patterns = Object.entries(earlier).map(([term, reason]) => {
  const literal = term.replace(/[.{}]/g, "\\$&")
  const left = term.startsWith("{") ? "" : "(?<![\\w-])"
  const right = /\w$/.test(term) ? "(?![\\w-])" : ""
  return { term, reason, pattern: new RegExp(left + literal + right, /[A-Z]/.test(term) ? "" : "i") }
})

/** How something is built is its architecture. The word is left for how a product looks, and for the names of others. */
const looks = /visual design|(?<![\w-])diagram-design(?![\w-])|docs\/evidence\/[\w-]*design[\w-]*\.md|\bcodesign\b|design red flags|exhaust-the-design-space|redesign-from-first-principles/gi
const vocabulary = [
  ...patterns.map(({ term, reason, pattern }) => ({ term, reason, isIn: (line: string) => pattern.test(line) })),
  { term: "design", reason: "what is built is an architecture, and design is only how a product looks", isIn: (line: string) => /design/i.test(line.replaceAll(looks, "")) }
]

/** A controller runs shell commands. A team session must use its tools, even for a program its role may run. */
const permissions = async () => {
  const { contracts } = await import("../src/core/program/contracts/index.ts")
  const { commandOf } = await import("../src/core/program/contract.ts")
  const { toolsOfRole } = await import("../src/core/program/tool.ts")
  const { teamRoles } = await import("../src/core/schema/ids.ts")
  const { controllerRuns } = await import("../src/programs/setup/narrow.ts")

  const commands = new Map<string, Set<string>>()
  const withAction = new Set<string>()
  for (const { name, forms } of contracts) {
    for (const [word, form] of Object.entries(forms)) {
      const command = commandOf(name, word)
      // Some contracts (account) already have two words in their name.
      if (command.includes(" ")) withAction.add(command.split(" ")[0]!)
      const allowed = controllerRuns.some((prefix) => command === prefix || command.startsWith(prefix + " "))
      commands.set("mstack " + command, new Set(allowed && form.who.includes("controller") ? ["controller"] : []))
    }
  }
  for (const role of teamRoles) {
    for (const { name } of toolsOfRole(contracts, role)) {
      if (!commands.has(name)) commands.set(name, new Set())
      commands.get(name)!.add(role)
    }
  }
  return { commands, withAction }
}

type Permissions = Awaited<ReturnType<typeof permissions>>

/** Keep only the program and its action, so two examples with different arguments count once. */
function* shell(code: string, { withAction }: Permissions) {
  for (const match of code.matchAll(/(?:^|[|;&])\s*(?:\$\s+)?mstack\s+([\w-]+)(?:\s+([\w-]+))?/g)) {
    const [, program = "", action] = match
    if (program.startsWith("-")) continue
    if (withAction.has(program) && action?.startsWith("-")) continue
    yield withAction.has(program) && action ? `mstack ${program} ${action}` : `mstack ${program}`
  }
}

/** A guide name, a field or the state of a point can have the same spelling as a tool. */
function* citedIn(lines: string[], rules: Permissions) {
  let fence = ""
  for (const line of lines) {
    const marker = /^\s*(```+|~~~+)/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = ""
      continue
    }
    if (fence || /^(?: {4}|\t|\s*\$ )/.test(line)) yield* shell(line, rules)
    if (fence) continue
    for (const match of line.matchAll(/`([^`]+)`/g)) {
      const code = match[1]!.trim()
      yield* shell(code, rules)
      const tool = /^(\w+)(?:\s+--.*)?$/.exec(code)?.[1]
      if (!tool || !rules.commands.has(tool)) continue
      const before = line.slice(0, match.index)
      if (/\b(?:guide|skill|field|key|state|value)\s+$/i.test(before)) continue
      if (code === "open" && !/\b(?:call|run|use|with|through)\s+$/i.test(before)) continue
      yield tool
    }
  }
}

const roleOf = (name: string) =>
  name === "portfolio-controller" ? "controller" : name === "architecture-reviewer" ? "reviewer" : name

/** Keep the names of the instructions in the report, even when two use the same session role. */
const checkCommands = (file: string, lines: string[], readers: string[], rules: Permissions) => {
  const warnings: string[] = []
  for (const command of new Set(citedIn(lines, rules))) {
    const allowed = rules.commands.get(command)
    const citation = `\`${file}\` cites \`${command}\``
    if (!allowed) {
      const [, program, action] = command.split(" ")
      const reason = !rules.withAction.has(program!) ? "no such program" : action ? "no such action" : "missing action"
      warnings.push(`${citation}: ${reason}`)
      continue
    }
    const denied = readers.filter((role) => !allowed.has(roleOf(role)))
    if (denied.length) warnings.push(`${citation}: ${denied.join(", ")} may not run it`)
  }
  return warnings
}

/** Read the list independently so a broken guide index still leaves each role's own checks. */
const readersOf = async (root: string) => {
  const { parse } = await import("yaml")
  const guides = parse(await readFile(join(root, "guides.yaml"), "utf8"), { prettyErrors: false, logLevel: "error" })?.guides
  if (!guides || typeof guides !== "object" || Array.isArray(guides)) throw new Error("expected a guides mapping")
  const readers = new Map<string, string[]>()
  for (const [role, ids] of Object.entries(guides)) {
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) throw new Error(`expected a guide list for ${role}`)
    for (const id of new Set(ids)) readers.set(id, [...(readers.get(id) ?? []), role])
  }
  return readers
}

/** Keep reading after a missing file or dependency and give each problem a single line. */
export const warningsIn = async (root: string) => {
  const commands: string[] = []
  const sizes: string[] = []
  const terms: string[] = []
  const unreadable: string[] = []
  const failed = (name: string) => (error: unknown) => {
    unreadable.push(`Could not read ${name}: ${String(error).split("\n")[0]}`)
  }
  const rules = await permissions().catch(failed("program contracts or role tools"))
  const readers = await readersOf(root).catch(failed("guides.yaml"))
  for (const [kind, limit] of Object.entries(limits)) {
    const names = await readdir(join(root, kind)).catch(failed(kind))
    if (!names) continue
    if (kind === "work" && readers) {
      for (const id of readers.keys()) {
        if (!names.includes(`${id}.md`)) unreadable.push(`Could not read work/${id}.md: listed in guides.yaml but missing`)
      }
    }
    for (const name of names.filter((name) => name.endsWith(".md")).sort()) {
      const file = `${kind}/${name}`
      const text = await readFile(join(root, file), "utf8").catch(failed(file))
      if (!text) continue
      const lines = text.split("\n")
      if (rules && kind !== "templates") {
        const id = name.slice(0, -3)
        const roles = kind === "roles" ? [id] : readers?.get(id) ?? []
        commands.push(...checkCommands(file, lines, roles, rules))
      }
      const words = text.match(/\S+/g)?.length ?? 0
      if (words > limit) sizes.push(`\`${file}\` has ${words} words (limit ${limit})`)
      for (const { term, reason, isIn } of vocabulary) {
        const at = lines.findIndex(isIn)
        if (at >= 0) terms.push(`\`${file}:${at + 1}\` mentions \`${term}\`: ${reason}`)
      }
    }
  }
  return { commands, sizes, terms, unreadable }
}

if (import.meta.main) {
  const { commands, sizes, terms, unreadable } = await warningsIn("guidance")
  console.log([
    "Commands", ...unreadable, ...commands,
    "Size", ...sizes,
    "Earlier vocabulary", ...terms,
    `${commands.length} commands, ${sizes.length} over the word limit, ${terms.length} earlier terms`
  ].join("\n"))
}
