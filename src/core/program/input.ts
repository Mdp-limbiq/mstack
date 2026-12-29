import { Effect } from "effect"
import { Misused } from "../schema/errors.ts"
import type { Form } from "./contract.ts"
import { now } from "./fields.ts"

// What comes on standard input, as the fields of a form.

export type InputKind = "none" | "prose" | "page" | "keys" | "ndjson"

export const inputKindOf = (its: Form): InputKind => {
  const shapes = new Set(now(its.input).filter(([, one]) => one.from === "input").map(([, one]) => one.shape))
  if (shapes.has("header")) return "page"
  if (shapes.has("prose")) return "prose"
  if (shapes.has("key")) return "keys"
  if (shapes.has("ndjson")) return "ndjson"
  return "none"
}

export const needsInput = (its: Form): boolean => now(its.input).some(([, one]) => one.from === "input" && one.required)

const keyOf = (its: Form, shape: string): string => now(its.input).find(([, one]) => one.shape === shape)![0]

const readKeys = (its: Form, text: string) =>
  Effect.gen(function*() {
    if (text.trim() === "") return {}
    const { parseYaml } = yield* Effect.promise(() => import("../schema/codec.ts"))
    const value = yield* Effect.fromResult(parseYaml(text)).pipe(
      Effect.mapError(({ satisfy, says }) => new Misused({ says: `standard input: ${says}. ${satisfy}` }))
    )
    if (value === null) return {}
    if (typeof value !== "object" || Array.isArray(value)) {
      return yield* new Misused({ says: "standard input has to be YAML with one key for each field" })
    }
    // An argument or an option has its own place, and a text on standard input cannot give it
    const mine = now(its.input).filter(([, one]) => one.shape === "key" || one.shape === "header").map(([key]) => key)
    const strange = Object.keys(value).filter((key) => !mine.includes(key))
    if (strange.length > 0) {
      const prose = strange.find((key) => its.input[key]?.shape === "prose")
      if (prose !== undefined) {
        return yield* new Misused({ says: `\`${prose}\` is not a YAML key. Put the text as it is after the second \`---\`` })
      }
      return yield* new Misused({ says: `standard input has ${strange.join(", ")}. It takes: ${mine.join(", ")}` })
    }
    return value as Record<string, unknown>
  })

const page = /^---\r?\n([\s\S]*?\n)?---(?:\r?\n|$)/

/** Bytes that are not UTF-8 would be changed in silence, so they are refused. */
const decodeText = (bytes: Uint8Array) =>
  Effect.try({
    // Without `ignoreBOM` the decoder would take three bytes away
    try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: () => new Misused({ says: "standard input is not text in UTF-8" })
  })

export const readFields = Effect.fnUntraced(function*(its: Form, bytes: Uint8Array) {
  const text = yield* decodeText(bytes)
  const kind = inputKindOf(its)
  const nothing: Record<string, unknown> = {}
  switch (kind) {
    case "none":
      return nothing
    case "prose":
      return text === "" && !needsInput(its) ? nothing : { [keyOf(its, "prose")]: text }
    case "page": {
      const found = page.exec(text)
      if (found === null) return text === "" && !needsInput(its) ? nothing : { [keyOf(its, "prose")]: text }
      return { ...(yield* readKeys(its, found[1] ?? "")), [keyOf(its, "prose")]: text.slice(found[0].length) }
    }
    case "keys":
      return yield* readKeys(its, text)
    case "ndjson": {
      const lines = text.split(/\r?\n/).map((one, index) => ({ one, at: index + 1 })).filter(({ one }) => one.trim() !== "")
      return {
        [keyOf(its, "ndjson")]: yield* Effect.forEach(lines, ({ at, one }) =>
          Effect.try({
            try: (): unknown => JSON.parse(one),
            catch: () => new Misused({ says: `line ${at} of standard input is not JSON` })
          }))
      }
    }
  }
})
