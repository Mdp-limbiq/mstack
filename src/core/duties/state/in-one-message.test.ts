import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { setClock } from "../../../../test/support/clock.ts"
import { layerStore } from "../../../../test/support/store.ts"
import { sha256 } from "../../schema/hash.ts"
import { readMessageBody } from "../../schema/message-text.ts"
import { longestBody } from "../../schema/messages.ts"
import { Store } from "../../services/store.ts"
import { firstOf, inOneMessage } from "./in-one-message.ts"
import { raiseFlag } from "./raise-flag.ts"

/** The text of the only flag that was sent, and the one of its file. */
const flagged = Effect.gen(function*() {
  const store = yield* Store
  const [sent] = yield* store.rows("outbox", { kind: "flag" })
  const [flag] = yield* store.rows("flag")
  const body = yield* store.readText({ path: sent!.body_path, sha256: sent!.body_sha256 })
  const { text } = yield* Effect.fromResult(readMessageBody("flag", body))
  return { length: body.length, text, path: flag!.text_path, whole: yield* store.readText({ path: flag!.text_path, sha256: flag!.text_sha256 }) }
})
const facts = { facts: ["it"], subject: "dsh" }

describe("a text that does not fit in a message", () => {
  it.effect("is cut at a line, says where all of it is, and one that fits is as it was", () =>
    Effect.gen(function*() {
      const store = yield* Store
      expect(yield* inOneMessage(store, "short")).toBe("short")
      const whole = Array.from({ length: 1000 }, (_, at) => `line ${at} of it`).join("\n")
      const cut = yield* inOneMessage(store, whole)
      expect(cut.length).toBeLessThanOrEqual(longestBody)
      const [kept, last] = cut.split("\n\n… ")
      expect(whole.startsWith(`${kept}\n`)).toBe(true)
      const path = /\.mstack\/state\/(\S+) of the project/.exec(last!)![1]!
      expect(yield* store.readText({ path, sha256: sha256(whole) })).toBe(whole)
      expect((yield* inOneMessage(store, "x".repeat(20_000))).length).toBe(longestBody)
    }).pipe(Effect.provide(layerStore)))

  it("a long list has its first names, and how many there are", () => {
    expect(firstOf(["a", "b"], 2)).toBe("a, b")
    expect(firstOf(["a", "b", "c", "d"], 2)).toBe("a, b, and 2 more")
  })
})

describe("a flag", () => {
  for (const [name, line] of Object.entries({
    "of a log": "at one place of the code",
    "with many short lines": "a",
    "with the colours and the quotes of a terminal": "\u001b[31m\"it\" broke\u001b[0m"
  })) {
    it.effect(`${name} that is too long is sent, and its file has all of it`, () =>
      Effect.gen(function*() {
        yield* setClock()
        const text = Array.from({ length: 6000 }, () => line).join("\n")
        expect(yield* raiseFlag(yield* Store, { ...facts, text })).toBe(true)
        const sent = yield* flagged
        expect(sent.length).toBeLessThanOrEqual(longestBody)
        expect(sent.text).toContain(sent.path)
        expect(sent.whole).toBe(text)
      }).pipe(Effect.provide(layerStore)))
  }

  it.effect("whose log has what looks like a key is sent without that line", () =>
    Effect.gen(function*() {
      yield* setClock()
      const key = `sk-${"a1B2c3D4".repeat(4)}`
      yield* raiseFlag(yield* Store, { ...facts, text: `dsh ended.\nit called with ${key}\nand it broke` })
      const { text, whole } = yield* flagged
      expect(whole).toBe(text)
      expect(text).toMatch(/^dsh ended\.\n\(this line has what looks like a key[^\n]*\nand it broke$/)
    }).pipe(Effect.provide(layerStore)))
})
