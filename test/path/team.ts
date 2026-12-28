import { Effect } from "effect"
import { read } from "../../src/core/guidance/fixtures/texts.ts"
import { Address, ReadingMode } from "../../src/core/schema/address.ts"
import type { TeamRole } from "../../src/core/schema/ids.ts"
import { printYaml } from "../../src/core/schema/codec.ts"
import { Store } from "../../src/core/services/store.ts"
import { call, say } from "../support/model-server/index.ts"
import type { ModelRequest, ScriptedSession, Step } from "../support/model-server/index.ts"
import { defaultProject, makeWorld, outsideTemporary } from "../support/world.ts"
import type { WorldOptions } from "../support/world.ts"

// The roles that nobody opens by hand, each with the prompt of mstack: a script finds its session by what the prompt says.

const cto = Address.make("general-cto")
const row = { model: "model-a", effort: "high", pool: "main" } as const

/** The same world, with a model for each of these roles. */
export const worldOf = (options: WorldOptions = {}) =>
  makeWorld({ inside: outsideTemporary, project: { roles: { ...defaultProject.roles, researcher: row, architect: row, documenter: row, operator: row } }, ...options })

/** The owner's chat says something to the general CTO, that has nothing else to do. */
export const tells = (text: string) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) => tx.send({ kind: "question", from: Address.make("controller"), to: cto, subject: "invoice-dates", body: { text } })))

export const wasTold = ({ conversation }: ModelRequest, text: string) => conversation.some((one) => one.kind === "user" && one.text.includes(text))
/** How many times a tool did what it was asked. */
export const didWell = ({ conversation }: ModelRequest, tool: string, about = "") =>
  conversation.filter(({ id, kind, text, tool: called }) =>
    kind === "call" && called === tool && text.includes(about) &&
    conversation.some((one) => one.kind === "result" && one.id === id && !/^(refused|error)/i.test(one.text))).length

type Role = TeamRole | ReadingMode
type Subject = string | Readonly<Record<string, string | number>>

/** Keep the surrounding text from the file so a change name in an overlap cannot select the wrong writer. */
const around = (file: string, slot: string, value: string | number) => {
  const [before, after] = file.split(`{{${slot}}}`)
  if (after === undefined) throw new Error(`missing slot ${slot}`)
  return before!.split(/\n|}}/).at(-1)! + value + after.split(/\n|{{/)[0]!
}

/** A script recognises the role from the current file, and the work from the facts of the test. */
export const isRole = (role: Role, about: Subject = "") => {
  const reader = ReadingMode.literals.some((mode) => mode === role)
  const file = read(`roles/${reader ? "architecture-reviewer" : role}.md`)
  const start = reader ? file.split(`{{#if mode.${role}}}`)[1]! : file
  const opening = around(start, "project.name", "Facturas")
  const facts = typeof about === "string" ? [about] : Object.entries(about).map(([slot, value]) => around(file, slot, value))
  return ({ system }: ModelRequest) => system.includes(opening) && facts.every((fact) => system.includes(fact))
}

export const roleIn = (name: string, role: Role, about: Subject, turns: ScriptedSession["turns"]): ScriptedSession => ({
  name,
  match: isRole(role, about),
  turns
})
/** The general CTO, that answers whatever it is told and has nothing more to do. */
export const ctoThat = (next: (request: ModelRequest) => Step | undefined): ScriptedSession =>
  roleIn("general-cto", "general-cto", "", (request) => next(request) ?? say("There is nothing else."))

/** The ids of what its prompt asks a reviewer. */
const questionsHeading = "**Questions for this one**"
/** The ones that the reviewer's file can ask, as it writes them. Read once: a file that stops writing them this way is one that this script cannot follow. */
const askable = (): ReadonlyArray<string> => {
  const file = read("roles/reviewer.md")
  const at = file.indexOf(questionsHeading)
  const ids = at < 0 ? [] : [...file.slice(at).matchAll(/- \*\*([a-z0-9-]+)\.\*\*/g)].map(([, id]) => id!)
  if (ids.length === 0) throw new Error(`roles/reviewer.md has no questions under ${questionsHeading} that this script can read`)
  return ids
}
/** The two that every review of this file is asked: its changes are on a path declared as danger. */
const always = ["harm", "danger"]
/** Wherever its prompt has them. A script that finds neither `harm` nor `danger` reads a prompt that it does not understand. */
export const questionsIn = ({ system, session }: Pick<ModelRequest, "system" | "session">) => {
  const lines = new Set(system.split("\n").flatMap((line) => /^- \*\*([a-z0-9-]+)\.\*\*/.exec(line)?.[1] ?? []))
  const found = askable().filter((id) => lines.has(id))
  const missing = always.filter((id) => !found.includes(id))
  if (missing.length > 0) {
    throw new Error(`reviewer (${session ?? "unknown session"}) found no question ${missing.join(" and ")} in its prompt:\n${system.split("\n").slice(0, 12).join("\n")}`)
  }
  return found
}
/** An answer to each one. */
export const reviews = (request: ModelRequest, given: Readonly<Record<string, unknown>>) =>
  call("review", { answers: questionsIn(request).map((id) => ({ row: id, ran: "I followed it", base: "as it was", branch: "as it says" })), ...given })

/** The records of a change that somebody merged, and of its item. */
export const mergedRecords = (name: string, commit: string, base: string, at = "2026-12-20T11:00:00.000Z") => ({
  "backlog/WEB-001.md": `---\n${
    printYaml({
      format: "2.0", rev: 2, id: "WEB-001", line: "web", milestone: null, priority: 1, state: "done", request: "upkeep", after: [], blocked_by: null,
      serves: "The invoices", opens: "cto"
    })
  }---\n# The date of an invoice\n`,
  [`changes/${name}.md`]: `---\n${
    printYaml({
      format: "2.0",
      rev: 2,
      name,
      item: "WEB-001",
      line: "web",
      kind: "fix",
      replaces: null,
      goal: "An invoice has the date of its customer",
      left_out: "The receipts",
      proof: "The invoice 1040",
      touches: ["src/"],
      after: [],
      architecture: null,
      no_architecture: null,
      opened: { at: "2026-12-20T10:00:00.000Z", by: "line-cto/web", base },
      outcome: "merged",
      merged: { at, commit, reviewed_commit: commit, rounds: 1, batch: "b-0001" },
      abandoned: null
    })
  }---\n\n## Reports\n\nOne.\n\n## Reviews\n\nOne.\n`
})
