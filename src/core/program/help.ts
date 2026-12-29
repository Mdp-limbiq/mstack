import { commandOf } from "./contract.ts"
import type { Contract, Form } from "./contract.ts"
import { now, optionName } from "./fields.ts"
import type { Field } from "./fields.ts"
import { inputKindOf } from "./input.ts"

const columns = (rows: ReadonlyArray<readonly [string, string]>): string => {
  const width = Math.max(0, ...rows.map(([left]) => left.length))
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}\n`).join("")
}

const optionText = (key: string, one: Field): string =>
  one.shape === "flag" ? `--${optionName(key)}` : `--${optionName(key)} ${one.value ?? `<${optionName(key)}>`}`

const usageOf = (command: string, its: Form): string => {
  const fields = now(its.input)
  const places = fields.filter(([, one]) => one.from === "argument").map(([key, one]) => {
    const name = one.value ?? `<${optionName(key)}>`
    return one.required ? name : `[${name}]`
  })
  const options = fields.filter(([, one]) => one.from === "option").map(([key, one]) =>
    one.required ? optionText(key, one) : `[${optionText(key, one)}]`
  )
  return ["mstack", command, ...places, ...options].join(" ") + (inputKindOf(its) === "none" ? "" : " < input")
}

const inputs = {
  none: "",
  prose: "On standard input, the text as it is:",
  page: "On standard input, optionally start with these keys in YAML between two lines of `---`:",
  keys: "On standard input, YAML with these keys:",
  ndjson: "On standard input, one JSON object for each line:",
  lines: "On standard input, one for each line:"
} as const

const common: ReadonlyArray<readonly [string, string]> = [
  ["--project <name|path>", "The project. Without it, the one of this folder or of its controller.yaml"],
  ["--json", "The result as JSON, or one JSON for each line when it is a list"],
  ["--help", "This text"],
  ["--version", "The version"]
]

export const helpOfForm = (its: Contract, word: string): string => {
  const form = its.forms[word]!
  const fields = now(form.input)
  const of = (from: Field["from"]) => fields.filter(([, one]) => one.from === from)
  const kind = inputKindOf(form)
  const doc = (one: Field) => one.required ? one.doc : `${one.doc}. Optional`
  const prose = of("input").find(([, one]) => one.shape === "prose")?.[1]
  const named = of("input").filter(([, one]) => one.shape !== "prose")
  return [
    `${form.does}\n\nUsage: ${usageOf(commandOf(its.name, word), form)}\n`,
    of("argument").length === 0 ? "" : `\n${columns(of("argument").map(([key, one]) => [one.value ?? `<${optionName(key)}>`, one.doc]))}`,
    `\n${
      columns([
        ...of("option").map(([key, one]) => [optionText(key, one), one.doc] as const),
        ...common.filter(([left]) => !of("option").some(([key]) => left.startsWith(`--${optionName(key)} `))),
        ...(form.writes !== false ? [["--request-id <uuid>", "Giving it twice with the same id changes nothing the second time"] as const] : [])
      ])
    }`,
    kind === "none" ? "" : `\n${inputs[kind]}\n${columns(named.map(([key, one]) => [key, doc(one)]))}`,
    kind === "page" ? "\nAfter the second `---`, the text as it is:\n" : "",
    prose === undefined ? "" : `  ${doc(prose)}\n`,
    "\nEnds with 0 done or yes, 1 refused or no, 2 used wrongly, 3 could not run, 4 time ran out.\n"
  ].join("")
}

export const helpOf = (its: Contract, word: string | undefined): string => {
  if ("only" in its.forms) return helpOfForm(its, "only")
  if (word !== undefined) return helpOfForm(its, word)
  return `Usage: mstack ${its.name} <one of these>\n\n${
    columns(Object.entries(its.forms).map(([one, form]) => [one, form.does]))
  }\n\`mstack ${its.name} <one of these> --help\` says the rest.\n`
}
