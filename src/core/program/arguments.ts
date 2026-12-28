import { parseArgs } from "node:util"
import type { ParseArgsConfig } from "node:util"
import { commandOf } from "./contract.ts"
import type { Contract, Form } from "./contract.ts"
import { now, optionName } from "./fields.ts"
import type { Field } from "./fields.ts"

// From the words of a command line to the fields of a form. It decides nothing about their values: the schema does.

export interface Common {
  readonly help: boolean
  readonly version: boolean
  readonly json: boolean
  readonly project: string | undefined
  readonly requestId: string | undefined
}

export type Parsed =
  | { readonly _tag: "Help"; readonly word: string | undefined }
  | { readonly _tag: "Version" }
  | { readonly _tag: "Wrong"; readonly word: string | undefined; readonly says: string }
  | {
    readonly _tag: "Run"
    readonly word: string
    readonly given: Readonly<Record<string, unknown>>
    readonly common: Common
  }

const common = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
  json: { type: "boolean" },
  project: { type: "string" },
  "request-id": { type: "string" }
} as const

type Values = Readonly<Record<string, string | boolean | ReadonlyArray<string | boolean> | undefined>>

const optionsOf = (its: Form | undefined): NonNullable<ParseArgsConfig["options"]> => ({
  ...common,
  ...Object.fromEntries((its === undefined ? [] : now(its.input)).filter(([, one]) => one.from === "option").map((
    [key, one]
  ) => [optionName(key), one.shape === "flag" ? { type: "boolean" as const } : { type: "string" as const, multiple: true }]))
})

const parse = (args: ReadonlyArray<string>, its: Form | undefined, strict: boolean) =>
  parseArgs({ args: [...args], options: optionsOf(its), allowPositionals: true, strict })

const numberOf = (text: string): unknown => (text.trim() === "" || Number.isNaN(Number(text)) ? text : Number(text))

/** What one option gives, or the sentence that says what is wrong. */
const valueOf = (name: string, one: Field, value: Values[string]): { readonly value: unknown } | string => {
  if (typeof value === "boolean") return { value }
  const all = (Array.isArray(value) ? value : [value]) as ReadonlyArray<string>
  if (one.shape === "list") return { value: all.flatMap((text) => text.split(",")).map((text) => text.trim()).filter((text) => text !== "") }
  if (all.length > 1) return `--${name} was given ${all.length} times`
  return { value: one.shape === "number" ? numberOf(all[0]!) : all[0]! }
}

const wrong = (word: string | undefined, says: string): Parsed => ({ _tag: "Wrong", word, says })

/** The first sentence of Node is enough: the rest is about its own programs. */
const said = (error: unknown): string => String(error instanceof Error ? error.message : error).split(". ")[0]!

/** Where the word that says the form is, among the options of all the forms. What follows one that takes a value is not it. */
export const placeOfWord = (its: ReadonlyArray<Contract>, args: ReadonlyArray<string>): number => {
  const withValue = new Set(
    [undefined, ...its.flatMap((one) => Object.values(one.forms))].flatMap((form) =>
      Object.entries(optionsOf(form)).filter(([, { type }]) => type === "string").map(([name]) => `--${name}`)
    )
  )
  return args.findIndex((one, index) => !one.startsWith("-") && !withValue.has(args[index - 1] ?? ""))
}

const splitWord = (its: Contract, args: ReadonlyArray<string>) => {
  if ("only" in its.forms) return { word: "only", rest: args }
  const at = placeOfWord([its], args)
  return at === -1
    ? { word: undefined, rest: args }
    : { word: args[at]!, rest: [...args.slice(0, at), ...args.slice(at + 1)] }
}

export const parseCommand = (its: Contract, args: ReadonlyArray<string>): Parsed => {
  const { rest, word } = splitWord(its, args)
  const form = word === undefined || !Object.hasOwn(its.forms, word) ? undefined : its.forms[word]

  // `--help` and `--version` answer also when the rest is wrong
  const loose = parse(rest, form, false).values as Values
  if (loose["help"] === true) return { _tag: "Help", word: form === undefined ? undefined : word }
  if (loose["version"] === true) return { _tag: "Version" }
  const words = Object.keys(its.forms).join(", ")
  if (word === undefined) return wrong(undefined, `\`mstack ${its.name}\` needs one of: ${words}`)
  if (form === undefined) return wrong(undefined, `\`mstack ${its.name}\` has no \`${word}\`. It has: ${words}`)

  let found: { readonly values: Values; readonly positionals: ReadonlyArray<string> }
  try {
    found = parse(rest, form, true) as typeof found
  } catch (error) {
    return wrong(word, said(error))
  }

  const fields = now(form.input)
  const given: Record<string, unknown> = {}
  for (const [key, one] of fields) {
    if (one.from !== "option") continue
    const name = optionName(key)
    const value = found.values[name]
    if (value === undefined) {
      if (one.required) return wrong(word, `--${name} is missing: ${one.doc}`)
      continue
    }
    const read = valueOf(name, one, value)
    if (typeof read === "string") return wrong(word, read)
    given[key] = read.value
  }

  const places = fields.filter(([, one]) => one.from === "argument")
  if (found.positionals.length > places.length) {
    const extra = found.positionals[places.length]!
    return wrong(word, `\`mstack ${commandOf(its.name, word)}\` does not take \`${extra}\`. A text goes on standard input`)
  }
  for (const [index, [key, one]] of places.entries()) {
    const value = found.positionals[index]
    if (value !== undefined) given[key] = value
    else if (one.required) return wrong(word, `<${optionName(key)}> is missing: ${one.doc}`)
  }

  const text = (name: string) => (typeof found.values[name] === "string" ? found.values[name] : undefined)
  const its_own = (name: string) => fields.some(([key, one]) => one.from === "option" && optionName(key) === name)
  return {
    _tag: "Run",
    word,
    given,
    common: {
      help: false,
      version: false,
      json: found.values["json"] === true,
      project: its_own("project") ? undefined : text("project"),
      requestId: text("request-id")
    }
  }
}
