import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Schema } from "effect"
import type { SchemaAST } from "effect"
import { describe, expect, it } from "vitest"
import { contracts } from "../program/contracts/index.ts"
import { version } from "../program/version.ts"
import {
  DigestLine,
  digestLines,
  digestTexts,
  failureClasses,
  failureClassOf,
  Fingerprint,
  fingerprintOf,
  Frame,
  Frames,
  inList,
  projectHash,
  Refused,
  Salt,
  Text,
  Version
} from "./index.ts"

const lists = { models: ["model-1"], rows: ["use-it"] }
const lines = digestLines(lists)

/** The places of a schema where a text could be anything. */
const freeTexts = (schema: Schema.Top): ReadonlyArray<string> => {
  const allowed = new Set(digestTexts.map((text) => text.ast.checks))
  const walk = (ast: SchemaAST.AST, path: string): ReadonlyArray<string> => {
    switch (ast._tag) {
      case "Union":
        return ast.types.flatMap((type) => walk(type, path))
      case "Objects":
        return [
          ...ast.propertySignatures.flatMap((property) => walk(property.type, `${path}.${String(property.name)}`)),
          ...ast.indexSignatures.map(() => `${path}[key]`)
        ]
      case "Literal":
      case "Number":
      case "Null":
        return []
      case "String":
        return ast.checks !== undefined && allowed.has(ast.checks) ? [] : [path]
      default:
        // An unknown, a list or a transformation is not something that a line has.
        return [path]
    }
  }
  return walk(schema.ast, "")
}

describe("the digest", () => {
  it.each(Object.entries(lines))("%s has no column for a free text", (_, line) => {
    expect(freeTexts(line)).toEqual([])
  })

  it("the walk fails on any other text, wherever it is", () => {
    const { calls } = lines
    const withOne = (field: Schema.Top) => freeTexts(Schema.Struct({ ...calls.fields, field }))
    for (const field of [
      Schema.String,
      Text,
      Schema.NullOr(Schema.String),
      Schema.optionalKey(Schema.String),
      Schema.Unknown,
      Schema.Array(Schema.String),
      Schema.Record(Schema.String, Schema.Int),
      Schema.Struct({ inside: Schema.String }),
      Schema.String.pipe(Schema.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
      Frame
    ]) {
      expect(withOne(field)).toHaveLength(1)
    }
    expect(withOne(Schema.optionalKey(Fingerprint))).toEqual([])
  })

  it("exports only the allowed kinds and columns", () => {
    const columns = Object.entries(lines).map(([kind, line]) => [kind, Object.keys(line.fields).join(" ")])
    expect(columns).toEqual([
      ["calls", "kind project day version program exit_code count seconds_p50 seconds_p95 seconds_max complete_since"],
      ["failures", "kind project day version fingerprint program class count"],
      ["checks", "kind project day version suite state count seconds_p50 seconds_p95"],
      ["check_weeks", "kind project day version full_p90 quick_p90"],
      ["reviews", "kind project day version round state scope count"],
      ["changes", "kind project day version change_kind outcome count rounds_p50 minutes_p50 minutes_p95"],
      ["tokens", "kind project day version role model turns tokens_in tokens_cached tokens_written tokens_out searches"],
      ["architectures", "kind project day version architecture_kind level role count sessions tokens_in tokens_cached tokens_out"],
      ["times", "kind project day version role llm_ms tool_ms ttft_ms ttft_steps"],
      ["waits", "kind project day version role waits_for count minutes"],
      ["duties", "kind project day version duty passed_up given_again"],
      ["capabilities", "kind project day version row opened"],
      ["prompts", "kind project day version role prompt_sha256 first_reviews first_reviews_passed"]
    ])
  })

  it("prints `other` for what is not in its list, and refuses it as it is", () => {
    const line = { kind: "tokens", project: "p-0123456789ab", day: "2026-12-23", version: null, role: "writer", turns: 1, tokens_in: 1, tokens_cached: 0, tokens_written: 0, tokens_out: 1, searches: 0 }
    const is = Schema.is(DigestLine(lists))
    expect(is({ ...line, model: "/Users/somebody/model" })).toBe(false)
    expect(is({ ...line, model: inList(lines.tokens.fields.model, "/Users/somebody/model") })).toBe(true)
    expect(is({ ...line, project: "facturas", model: "model-1" })).toBe(false)
    expect(is({ ...line, project: undefined, model: "model-1" })).toBe(false)
    expect(inList(lines.tokens.fields.model, "model-1")).toBe("model-1")
    expect(inList(lines.tokens.fields.model, "secret")).toBe("other")
  })

  it("keeps the program names of the contracts and groups retired names as other", () => {
    for (const { fields: { program } } of [lines.calls, lines.failures]) {
      expect(program.literals).toEqual([...contracts.map(({ name }) => name), "other"])
      for (const name of ["migrate", "account retired"]) {
        expect(inList(program, name)).toBe("other")
        expect(Schema.is(program)(name)).toBe(false)
      }
    }
  })

  it("names a project by a hash that needs the salt", () => {
    const [one, two] = ["0", "1"].map((digit) => Salt.make(digit.repeat(64))) as [Salt, Salt]
    expect(projectHash(one, "/a")).toMatch(/^p-[0-9a-f]{12}$/)
    expect(projectHash(one, "/a")).toBe(projectHash(one, "/a"))
    expect(new Set([projectHash(one, "/a"), projectHash(two, "/a"), projectHash(one, "/b")]).size).toBe(3)
  })
})

describe("a failure", () => {
  it("has its class only when it is in the list", () => {
    expect(failureClassOf(new Refused({ rule: "a", says: "b", satisfy: "c" }))).toBe("Refused")
    expect(failureClassOf(new TypeError("x"))).toBe("TypeError")
    class SecretProject extends Error {
      override readonly name = "SecretProject"
    }
    for (const error of [new SecretProject(), { _tag: "SecretProject", name: "Error" }, "text", null, undefined]) {
      expect(failureClassOf(error)).toBe("Unknown")
    }
  })

  it("every error of mstack is in the list", () => {
    const root = fileURLToPath(new URL("../../", import.meta.url))
    const ours = globSync("**/*.ts", { cwd: root })
      .filter((file) => !file.endsWith(".test.ts"))
      .flatMap((file) => [...readFileSync(`${root}${file}`, "utf8").matchAll(/TaggedError<\w+>\(\)\(\s*"(\w+)"/g)].map((match) => match[1] ?? ""))
    expect(ours).toContain("Refused")
    expect(ours.filter((name) => !(failureClasses as ReadonlyArray<string>).includes(name))).toEqual([])
  })

  it.each(["dist/check.mjs:3:120", "dist/account/status.mjs:1:1", "dist/parts/chunk-BP6BIKNZ.mjs:1:20394"])("%s is a frame", (frame) => {
    expect(Schema.is(Frame)(frame)).toBe(true)
  })

  it.each(["/Users/a/x/dist/check.mjs:3:1", "dist/../../secret.mjs:1:1", "dist/check.mjs", "src/check.ts:1:1", "dist/a b.mjs:1:1", "node_modules/effect/dist/Effect.js:1:1", "dist/check.mjs:1:1\nmore"])(
    "%j is not",
    (frame) => {
      expect(Schema.is(Frame)(frame)).toBe(false)
    }
  )

  it("has five frames at most", () => {
    const frame = Frame.make("dist/check.mjs:3:120")
    expect(Schema.is(Frames)(Array.from({ length: 5 }, () => frame))).toBe(true)
    expect(Schema.is(Frames)(Array.from({ length: 6 }, () => frame))).toBe(false)
  })

  it("has a fingerprint of the four things, and each one changes it", () => {
    const failure = { program: "check", version: Version.make(version), class: "TypeError", frames: [Frame.make("dist/check.mjs:3:120")] } as const
    const all = [failure, { ...failure, program: "open" }, { ...failure, version: Version.make("9.9.9") }, { ...failure, class: "RangeError" as const }, { ...failure, frames: [] }]
    expect(new Set(all.map(fingerprintOf)).size).toBe(5)
    expect(fingerprintOf({ ...failure })).toBe(fingerprintOf(failure))
  })
})
