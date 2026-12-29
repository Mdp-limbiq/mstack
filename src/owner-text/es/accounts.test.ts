import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { parseYaml } from "../../core/schema/codec.ts"
import texts from "./accounts.ts"

interface Providers {
  readonly providers: ReadonlyArray<{ readonly id: string; readonly sign_in?: string; readonly left: { readonly source: string; readonly needs: string } | null }>
}

describe("the question of `account add` about where the plan is read", () => {
  const packaged = parseYaml(readFileSync(join(import.meta.dirname, "../../../providers.yaml"), "utf8"))
  if (packaged._tag === "Failure") throw new Error("providers.yaml cannot be read")
  const { providers } = packaged.success as Providers
  const asked = providers.filter(({ left, sign_in }) => left !== null && sign_in === "browser")

  it("is in Spanish for every plan of providers.yaml, with no word of its `needs`", () => {
    expect(asked.map(({ id }) => id)).toContain("chatgpt-plan")
    for (const { left } of asked) {
      const question = texts.quotaFrom(left!.source)
      expect(question).not.toContain(left!.needs)
      expect(question).not.toContain(left!.source)
      expect(question).toMatch(/^Para ver cuánto queda del plan hace falta: .+\. ¿En qué carpeta está\? Déjalo vacío si no lo tienes: $/)
    }
    expect(texts.quotaFrom("codex-app-server")).toContain("Codex con la sesión iniciada en esta misma cuenta, en este computador")
  })

  it("names a reader that it does not know, and shows nothing in English", () => {
    expect(texts.quotaFrom("another-reader")).toBe("Para ver cuánto queda del plan hace falta: el programa «another-reader». ¿En qué carpeta está? Déjalo vacío si no lo tienes: ")
  })
})
