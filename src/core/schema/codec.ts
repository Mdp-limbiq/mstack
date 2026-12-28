import { Result, Schema } from "effect"
import { isMap, isScalar, parseDocument, stringify } from "yaml"
import { ended, linesOf, parseBody, printBody } from "./body.ts"
import type { Body } from "./body.ts"
import { Refused } from "./errors.ts"

// Text to values and back. The only file that knows the package `yaml`.

const unread = (rule: string, says: string, satisfy: string) => new Refused({ rule, says, satisfy })

// ---------------------------------------------------------------- YAML

const lineAt = (text: string, position: number) => text.slice(0, position).split("\n").length

const document = (text: string) => {
  const parsed = parseDocument(text, { prettyErrors: false, version: "1.2" })
  const error = parsed.errors[0] ?? parsed.warnings[0]
  // The message of the package may quote the text, and the text may hold what must not be printed.
  return error === undefined
    ? Result.succeed(parsed)
    : Result.fail(unread("yaml", `line ${lineAt(text, error.pos[0])} is not YAML (${error.code})`, "Put a text with : # or { inside quotes"))
}

/** JavaScript moves integer keys to the front of an object. Keep the source order for headers that have them. */
export const headerOrder = Symbol("header order")

const yamlValue = (text: string, header: boolean): Result.Result<unknown, Refused> =>
  Result.flatMap(document(text), (parsed) =>
    Result.try({
      try: (): unknown => {
        const value = parsed.toJS()
        if (header && isMap(parsed.contents) && Object.keys(value).some((key) => /^\d+$/.test(key))) {
          value[headerOrder] = parsed.contents.items.flatMap(({ key }) => isScalar(key) ? [String(key.value)] : [])
        }
        return value
      },
      catch: () => unread("yaml", "it uses an alias that cannot be read", "Write the value in each place")
    }))

export const parseYaml = (text: string) => yamlValue(text, false)
export const parseHeaderYaml = (text: string) => yamlValue(text, true)

export const printYaml = (value: unknown): string => stringify(value, { lineWidth: 0, version: "1.2" })

/** Sets or removes keys of the first level, and leaves the rest as it was written, comments included. */
export const editYaml = (text: string, changes: Readonly<Record<string, unknown>>, remove: ReadonlyArray<string> = []): Result.Result<string, Refused> =>
  Result.map(document(text), (parsed) => {
    for (const key of remove) parsed.delete(key)
    for (const [key, value] of Object.entries(changes)) {
      const plain = value === null || typeof value !== "object"
      // A plain value goes into the node that is there, and so keeps the comment beside it.
      parsed.set(key, plain ? value : parsed.createNode(value))
    }
    return parsed.toString({ lineWidth: 0 })
  })

// ---------------------------------------------------------------- Schemas over values

type Plain = Schema.Codec<unknown, unknown>

/** With no unknown key, and with every fault at once: who wrote it corrects it in one go. */
export const decodeWith =
  <S extends Plain>(schema: S, rule: string) =>
  (value: unknown): Result.Result<S["Type"], Refused> =>
    Schema.decodeUnknownResult(schema)(value, { onExcessProperty: "error", errors: "all" }).pipe(
      Result.mapError((error) => unread(rule, error.message, "Correct each field that is named"))
    )

/** With the keys in the order of the schema, so that a file is written the same way each time. */
export const encodeWith =
  <S extends Plain>(schema: S, rule: string) =>
  (value: S["Type"]): Result.Result<S["Encoded"], Refused> =>
    Schema.encodeUnknownResult(schema)(value, { onExcessProperty: "error", errors: "all" }).pipe(
      Result.map((encoded) => inOrder(schema, encoded)),
      Result.mapError((error) => unread(rule, error.message, "Correct each field that is named"))
    )

const inOrder = (schema: unknown, encoded: unknown): unknown => {
  if (encoded === null || typeof encoded !== "object" || Array.isArray(encoded)) return encoded
  const fields = Object.keys((schema as { readonly fields?: object }).fields ?? {})
  const known = fields.filter((key) => key in encoded)
  return Object.fromEntries([...known, ...Object.keys(encoded).filter((key) => !known.includes(key))].map((key) => [key, (encoded as Record<string, unknown>)[key]]))
}

// ---------------------------------------------------------------- Markdown with a YAML header

export interface Markdown extends Body {
  readonly header: unknown
}

interface Halves {
  readonly yaml: string
  readonly body: string
}

const halves = (text: string): Result.Result<Halves, Refused> => {
  const lines = linesOf(text)
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---")
  return lines[0]?.trimEnd() === "---" && end > 0
    ? Result.succeed({ yaml: lines.slice(1, end).join(""), body: lines.slice(end + 1).join("") })
    : Result.fail(unread("record-header", "it does not start with a header", "Start with a line ---, then the header in YAML, then another line ---"))
}

export const parseMarkdown = (text: string): Result.Result<Markdown, Refused> =>
  Result.flatMap(halves(text), ({ yaml, body }) => Result.map(parseHeaderYaml(yaml), (header) => ({ header, ...parseBody(body) })))

const same = (a: Body, b: Body) =>
  ended(a.before) === b.before &&
  a.sections.length === b.sections.length &&
  a.sections.every(({ heading, text }, index) => heading === b.sections[index]?.heading && ended(text) === b.sections[index]?.text)

/** Refuses a body that would be read back as another one, such as a report with a `## ` of its own. */
export const printMarkdown = (value: Markdown): Result.Result<string, Refused> => {
  const body = printBody(value)
  return same(value, parseBody(body))
    ? Result.succeed(`---\n${printYaml(value.header)}---\n${body}`)
    : Result.fail(
        unread("record-headings-in-text", "a text has a heading of the level of the record, or a block of code with no end", "Use ### or lower inside a section, and close each block of code")
      )
}

/** Sets some keys of the header. The rest of the header and the body stay as they were written. */
export const editHeader = (text: string, changes: Readonly<Record<string, unknown>>): Result.Result<string, Refused> =>
  Result.flatMap(halves(text), ({ yaml, body }) => Result.map(editYaml(yaml, changes), (edited) => `---\n${edited}---\n${body}`))

// ---------------------------------------------------------------- Rows separated by tabs

const escapes: Readonly<Record<string, string>> = { "\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r" }
const unescapes: Readonly<Record<string, string>> = { "\\": "\\", t: "\t", n: "\n", r: "\r" }

/** One line, with its end. A tab, a new line and a backslash inside a cell are written as \t, \n and \\. */
export const printRow = (columns: ReadonlyArray<string>, row: Readonly<Record<string, string>>): string =>
  `${columns.map((column) => (row[column] ?? "").replace(/[\\\t\n\r]/g, (one) => escapes[one] ?? one)).join("\t")}\n`

export const parseRows = (columns: ReadonlyArray<string>, text: string): Result.Result<ReadonlyArray<Record<string, string>>, Refused> => {
  const [head, ...lines] = text.split("\n").map((line) => line.replace(/\r$/, ""))
  if (head !== columns.join("\t")) {
    return Result.fail(unread("rows-header", "the first line does not name the columns", `Start with: ${columns.join(", ")}, separated by tabs`))
  }
  const rows: Array<Record<string, string>> = []
  for (const [index, line] of lines.entries()) {
    if (line === "") continue
    const cells = line.split("\t")
    if (cells.length !== columns.length) {
      return Result.fail(unread("rows-cells", `line ${index + 2} has ${cells.length} cells and not ${columns.length}`, "Write a tab inside a cell as \\t"))
    }
    rows.push(Object.fromEntries(columns.map((column, at) => [column, (cells[at] ?? "").replace(/\\(.)/g, (all, one: string) => unescapes[one] ?? all)])))
  }
  return Result.succeed(rows)
}

export const printRows = (columns: ReadonlyArray<string>, rows: ReadonlyArray<Readonly<Record<string, string>>>): string =>
  `${columns.join("\t")}\n${rows.map((row) => printRow(columns, row)).join("")}`
