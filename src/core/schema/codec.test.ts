import { it as effectIt } from "@effect/vitest"
import { Result, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  Commit,
  editHeader,
  findSecrets,
  lowerHeadings,
  parseBody,
  parseMarkdown,
  parseRows,
  parseYaml,
  printBody,
  printMarkdown,
  printRow,
  printRows,
  printYaml,
  readDecisionLog,
  refuseSecrets,
  sectionOf,
  titleOf
} from "./index.ts"

const failed = <A>(result: Result.Result<A, { readonly rule: string }>) => (Result.isFailure(result) ? result.failure.rule : "accepted")

describe("YAML", () => {
  effectIt.prop("gives back any value", { value: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Boolean, Schema.Null, Schema.Array(Schema.String)])) }, ({ value }) => {
    expect(Result.getOrThrow(parseYaml(printYaml(value)))).toEqual(value)
  })

  it.each(["12345678", "1e234567", "yes", "null", "$1500", " a ", "a: b # c", "línea\ncon: dos\n", "\tx", "2026-12-23", "| x |"])("keeps the text %j", (text) => {
    expect(Result.getOrThrow(parseYaml(printYaml({ text })))).toEqual({ text })
  })

  it("does not take a commit of only digits that somebody wrote with no quotes", () => {
    expect(Schema.is(Commit)(Result.getOrThrow(parseYaml("12345678")))).toBe(false)
    expect(Schema.is(Commit)(Result.getOrThrow(parseYaml('"12345678"')))).toBe(true)
  })

  it("refuses a key that is there twice, and names the line and not the text", () => {
    const refused = parseYaml("a: 1\nb: 2\na: hidden\n")
    expect(failed(refused)).toBe("yaml")
    expect(Result.isFailure(refused) && refused.failure.says).toContain("line 3")
    expect(Result.isFailure(refused) && refused.failure.message).not.toContain("hidden")
  })
})

describe("Markdown with a header", () => {
  const body = "# Title\n\nbefore\n\n## One\n\n### Inside\n```md\n## not a heading\n```\n## Two\nlast\n"

  it("splits by the headings, and not inside a block of code", () => {
    const parsed = parseBody(body)
    expect(parsed.sections.map(({ heading }) => heading)).toEqual(["One", "Two"])
    expect(titleOf(parsed)).toBe("Title")
    expect(sectionOf(parsed, "Two")).toBe("last")
    expect(sectionOf(parsed, "Three")).toBeUndefined()
  })

  const Piece = Schema.Literals(["## A\n", "## \n", "text\n", "\n", "```\n", "~~~\n", "````ts\n", "# T\n", "### B\n", "  ```\n", "##C\n", "---\n", "a\r\n"])
  effectIt.prop("gives back any body, byte by byte", { pieces: Schema.Array(Piece) }, ({ pieces }) => {
    expect(printBody(parseBody(pieces.join("")))).toBe(pieces.join(""))
  })

  it("gives back the whole text", () => {
    const text = `---\na: 1\n---\n${body}`
    expect(Result.getOrThrow(Result.flatMap(parseMarkdown(text), printMarkdown))).toBe(text)
  })

  it("changes a header and leaves the rest as it was written", () => {
    const text = `---\nrev: 1 # the version\na: "x"   # why\n---\n${body}`
    expect(Result.getOrThrow(editHeader(text, { rev: 2 }))).toBe(`---\nrev: 2 # the version\na: "x" # why\n---\n${body}`)
  })

  it("refuses a section that would be read as two, or that would swallow the next one", () => {
    const value = (text: string) => ({ header: {}, before: "", sections: [{ heading: "One", text }, { heading: "Two", text: "x" }] })
    expect(failed(printMarkdown(value("## Of the writer\n")))).toBe("record-headings-in-text")
    expect(failed(printMarkdown(value("```\nno end\n")))).toBe("record-headings-in-text")
    expect(failed(printMarkdown(value(lowerHeadings("## Of the writer\n", 3))))).toBe("accepted")
  })

  it("lowers the headings of a text together", () => {
    expect(lowerHeadings("# A\n## B\n```\n# code\n```\n", 3)).toBe("### A\n#### B\n```\n# code\n```\n")
    expect(lowerHeadings("#### A\n", 3)).toBe("#### A\n")
    expect(lowerHeadings("no heading", 3)).toBe("no heading")
  })

  it("refuses a text with no header", () => {
    expect(failed(parseMarkdown("# Title\n"))).toBe("record-header")
    expect(failed(parseMarkdown("---\na: 1\n"))).toBe("record-header")
  })
})

describe("rows", () => {
  effectIt.prop("keep a tab, a new line and a backslash inside a cell", { a: Schema.String, b: Schema.String }, ({ a, b }) => {
    expect(Result.getOrThrow(parseRows(["a", "b"], printRows(["a", "b"], [{ a, b: `${b}.` }])))).toEqual([{ a, b: `${b}.` }])
  })

  it("refuses another first line, and a row with a cell more", () => {
    expect(failed(parseRows(["a", "b"], "a\n"))).toBe("rows-header")
    expect(failed(parseRows(["a", "b"], "a\tb\n1\t2\t3\n"))).toBe("rows-cells")
  })

  it("reads a log, and one of the old system with no evidence", () => {
    const row = { at: "2026-12-23T10:00:00Z", actor: "answer", subject: "x", decision: "y", why: "dos\nlíneas", evidence: "" }
    const text = `at\tactor\tsubject\tdecision\twhy\tevidence\n${printRow(["at", "actor", "subject", "decision", "why", "evidence"], row)}`
    expect(Result.getOrThrow(readDecisionLog(text))).toEqual([row])
    expect(failed(readDecisionLog(text.replace("2026", "x")))).toBe("rows-schema")
  })
})

describe("secrets", () => {
  // Built in pieces, so that no scan of this repository takes them for real ones.
  const x = (length: number) => "a1B2c3D4e5".repeat(10).slice(0, length)
  it.each([
    `-----BEGIN RSA ${"PRIVATE"} KEY-----`,
    `sk-${x(24)}`,
    `AI${"za"}${x(35)}`,
    `GOC${"SPX"}-${x(28)}`,
    `AK${"IA"}${"A1B2C3D4".repeat(2)}`,
    `gh${"p"}_${x(36)}`,
    `github_${"pat"}_${x(40)}`,
    `gl${"pat"}-${x(20)}`,
    `np${"m"}_${x(36)}`,
    `xo${"xb"}-${x(20)}`,
    `sk_${"live"}_${x(24)}`,
    `ey${"J"}${x(12)}.ey${"J"}${x(12)}.${x(20)}`,
    `Authorization: Bearer ${x(30)}`,
    `postgres://admin:${x(12)}@host/db`,
    `password: ${x(10)}`,
    `API_KEY="${x(16)}"`,
    `"access_token": "${x(16)}"`
  ])("finds one, and says the line and not the value: %#", (secret) => {
    const refused = refuseSecrets(`first line\nsecond ${secret} more\n`)
    expect(refused?.rule).toBe("no-key")
    expect(refused?.says).toContain("line 2 ")
    expect(refused?.message).not.toContain(x(10))
    expect(refused?.message).not.toContain("A1B2C3D4")
  })

  it.each([
    "key: file:mstack-key-1",
    "tokens: 12345678",
    "The token is new after each start.",
    `sha256: ${"0123456789abcdef".repeat(4)}`,
    "7f1c0000-0000-4000-8000-000000000000",
    "password: <the one of the server>",
    "API_KEY=$SECRET_1234",
    "api_key: process.env.KEY1",
    "https://example.com:8080/path@2",
    "Sí, la A, hasta $1500 por mes.",
    "task-force-of-the-long-name-2026-12-23",
    "basic understanding of the problem"
  ])("leaves alone: %s", (text) => {
    expect(findSecrets(text)).toEqual([])
  })
})
