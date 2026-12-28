import { isQuotaExceededError } from "@deepseek-ai/dsh-llm"
import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { readFileSync } from "node:fs"
import { assetPath } from "../../core/program/assets.ts"
import { readYamlFile, yamlFiles } from "../../core/schema/machine/index.ts"
import type { Provider } from "../../core/schema/machine/index.ts"
import { spentCode } from "./spent.ts"

const readShipped = Effect.map(Effect.fromResult(readYamlFile(yamlFiles.providers, readFileSync(assetPath("providers.yaml"), "utf8"))), ({ providers }) => providers)
/** What a provider answers, by its row, that dsh knows by itself. If it forgets one, the code goes back to its row. */
const ofDsh = { "openai-key": "insufficient_quota", "deepseek-key": "Insufficient Balance", "google-key": "quota_exceeded" } as Readonly<Record<string, string>>

it.effect("the rows have only the codes that dsh does not know: one that it learns has to be taken out of its row", () =>
  Effect.gen(function*() {
    const all = (yield* readShipped).flatMap(({ spent }) => spent.codes ?? [])
    expect(all.length).toBeGreaterThan(10)
    expect(all.filter((code) => isQuotaExceededError(code))).toEqual([])
  }))

it.effect("dsh still knows the ones that are not in the rows", () =>
  Effect.gen(function*() {
    expect(Object.values(ofDsh).filter((code) => !isQuotaExceededError(code))).toEqual([])
    const rows = yield* readShipped
    for (const [id, code] of Object.entries(ofDsh)) {
      expect(spentCode(rows.find((one) => one.id === id)!, `429 {"error":{"code":"${code}"}}`), id).toBeNull()
    }
  }))

it("an account is spent by a code of its row, by what dsh knows, and by nothing else", () => {
  const row = { spent: { codes: ["its_own_code"] } } as unknown as Provider
  expect(spentCode(row, "429 its_own_code: no more")).toBe("its_own_code")
  expect(spentCode(row, "You exceeded your current quota")).toBeNull()
  expect(spentCode(row, "429 too many requests")).toBeUndefined()
  expect(spentCode({ spent: { codes: [] } } as unknown as Provider, "its_own_code")).toBeUndefined()
})
