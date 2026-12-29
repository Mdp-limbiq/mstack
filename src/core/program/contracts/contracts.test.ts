import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { accountForms } from "../../../programs/account/index.ts"
import { pathOf, programNames } from "../../../programs/index.ts"
import { teamRoles } from "../../schema/ids.ts"
import { commandOf } from "../contract.ts"
import { optionName } from "../fields.ts"
import type { Field } from "../fields.ts"
import { toolsOfRole } from "../tool.ts"
import { contracts } from "./index.ts"

describe("command lines", () => {
  // The side that runs the command, the number of positional arguments and the options of each form.
  const commands = [
    ["controller here", "owner", 0, ["host", "narrow", "project", "tool"]],
    ["brief", "project", 1, ["sources"]],
    ["inbox", "project", 0, ["after", "all", "follow", "shown"]],
    ["wait", "owner", 0, ["timeout"]],
    ["request draft", "project", 1, []],
    ["request confirm", "project", 1, ["text"]],
    ["request withdraw", "project", 1, []],
    ["request accept", "project", 1, []],
    ["request return", "project", 1, []],
    ["request take", "project", 1, []],
    ["request done", "project", 1, []],
    ["answer", "project", 1, ["option"]],
    ["progress", "project", 0, ["all"]],
    ["status", "project", 1, []],
    ["board", "owner", 0, []],
    ["session show", "project", 1, ["last"]],
    ["open", "project", 1, ["after", "amend", "item", "kind", "no-architecture", "replaces", "self", "touches", "undo"]],
    ["direct", "project", 1, []],
    ["merge", "project", 0, ["run"]],
    ["abandon", "project", 1, []],
    ["research ask", "project", 0, []],
    ["research answer", "project", 1, []],
    ["architecture ask", "project", 1, ["kind"]],
    ["architecture submit", "project", 1, []],
    ["architecture decide", "project", 1, ["decision"]],
    ["architecture drop", "project", 1, []],
    ["architecture read", "project", 1, ["point", "whole"]],
    ["architecture move", "project", 1, []],
    ["infrastructure read", "project", 0, ["only"]],
    ["ask-owner", "project", 0, []],
    ["notify-owner", "project", 0, ["kind"]],
    ["submit", "project", 0, []],
    ["check", "project", 1, ["again", "detach", "own", "suite"]],
    ["serve", "project", 1, ["side", "stop"]],
    ["review", "project", 1, ["architecture", "commit"]],
    ["send", "project", 1, ["note", "reply-to", "stop"]],
    ["pending give", "project", 1, ["about", "by"]],
    ["pending later", "project", 1, ["by"]],
    ["pending done", "project", 1, []],
    ["pending drop", "project", 1, []],
    ["pending list", "project", 0, ["all"]],
    ["record get", "project", 2, []],
    ["record list", "project", 1, []],
    ["record put", "project", 2, ["rev"]],
    ["record log", "project", 0, []],
    ["record check", "project", 0, []],
    ["flag settle", "project", 1, []],
    ["runbook report", "project", 1, []],
    ["runbook run", "project", 1, []],
    ["guide", "project", 1, []],
    ["events", "project", 0, ["follow", "since", "stats"]],
    ["telemetry digest", "project", 0, ["since"]],
    ["supervise", "project", 0, ["pause", "stop"]],
    ["notifier", "owner", 0, []],
    ["hook", "owner", 1, ["tool"]],
    ["cleanup", "project", 0, ["dry-run"]],
    ["init", "project", 0, []],
    ["setup", "both", 0, ["host-key", "install", "remove", "upgrade"]],
    ["capabilities", "project", 0, ["probe", "report", "since"]],
    ["rebuild", "project", 0, []],
    ["retire", "project", 0, []],
    ["account add", "project", 1, ["monthly-usd", "pool", "projects"]],
    ["account sign-in", "owner", 2, []],
    ["account pool", "project", 1, ["projects"]],
    ["account limit", "project", 2, []],
    ["account list", "project", 0, []],
    ["account providers", "project", 0, []],
    ["account check", "project", 1, []],
    ["account report", "project", 0, ["by", "waits"]],
    ["account status", "project", 2, ["all", "fresh"]],
    ["account use", "project", 2, ["all", "pool", "several"]],
    ["account model", "project", 2, ["effort", "pool"]],
    ["product ask", "project", 1, []],
    ["product answer", "project", 1, []],
    ["product reply", "project", 1, []],
    ["product close", "project", 1, ["text"]],
    ["release propose", "project", 0, ["environment", "page"]],
    ["release approve", "project", 1, []]
  ] as const

  const forms = contracts.flatMap(({ name, runsOn, forms }) =>
    Object.entries(forms).map(([word, form]) => ({ command: commandOf(name, word), runsOn, input: form.input as Record<string, Field> }))
  )

  it("covers every form once", () => {
    expect(forms.map(({ command }) => command).sort()).toEqual(commands.map(([command]) => command).sort())
  })

  it.each(commands)("%s runs on the right side with its own arguments and options", (name, side, places, options) => {
    const { runsOn, input } = forms.find(({ command }) => command === name)!
    expect(runsOn).toBe(side)
    expect(Object.values(input).filter((field) => field.from === "argument")).toHaveLength(places)
    expect(Object.keys(input).filter((key) => input[key]!.from === "option").map(optionName).sort()).toEqual(options)
  })
})

it("reaches each contract once through the shell and its module path", () => {
  const paths = programNames.flatMap((name) =>
    name === "account" ? accountForms.map((word) => `programs/account/${word}`) : [`programs/${name}`]
  )
  expect(new Set(paths).size).toBe(contracts.length)
  expect(paths.sort()).toEqual(contracts.map(({ name }) => pathOf(name)).sort())
})

it("names only refusals found outside contracts, tests and their translations", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url))
  const strings = new Set<string>()
  const exclude = ["**/*.test.ts", "**/fixtures/**", "core/program/contracts/**", "owner-text/**"]
  for (const file of globSync("**/*.ts", { cwd: root, exclude })) {
    for (const match of readFileSync(root + file, "utf8").matchAll(/(["'`])([a-z][a-z0-9-]*)\1/g)) strings.add(match[2]!)
  }
  for (const { name, forms } of contracts) {
    for (const [word, { refusals }] of Object.entries(forms)) {
      expect(refusals.filter((id) => !strings.has(id)), commandOf(name, word)).toEqual([])
    }
  }
})

it("names the rules in one way, once for each form", () => {
  for (const its of contracts) {
    for (const form of Object.values(its.forms)) {
      expect(new Set(form.refusals).size, its.name).toBe(form.refusals.length)
      for (const id of form.refusals) expect(id).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/)
    }
  }
})

describe("tools available to each role", () => {
  const shared = ["account_status", "brief", "pending_done", "pending_drop", "pending_give", "pending_later", "pending_list", "record_get", "record_list", "record_put", "send", "status"]
  const cto = [
    ...shared, "abandon", "architecture_ask", "architecture_read", "architecture_decide", "architecture_drop",
    "ask_owner", "check", "direct", "events", "flag_settle", "notify_owner", "open", "record_log",
    "research_ask", "runbook_run", "serve", "submit"
  ]
  const allowed = {
    "general-cto": [...cto, "account_list", "account_providers", "account_report", "product_ask", "request_done", "request_take"],
    "line-cto": [...cto, "product_ask"],
    "infrastructure-cto": [...cto, "architecture_move", "release_propose"],
    writer: [...shared, "check", "serve", "submit"],
    reviewer: [...shared, "check", "review", "serve"],
    researcher: [...shared, "research_answer"],
    architect: [...shared, "architecture_read", "architecture_submit", "product_ask", "research_ask"],
    documenter: [...shared, "check", "open", "serve", "submit"],
    operator: [...shared, "runbook_report"],
    product: [...shared, "product_answer", "research_ask"]
  }

  it("covers every team role", () => expect(Object.keys(allowed).sort()).toEqual([...teamRoles].sort()))

  it.each(teamRoles)("%s gets only its allowed tools", (role) => {
    expect(toolsOfRole(contracts, role).map((tool) => tool.name)).toEqual(allowed[role].toSorted())
  })
})
