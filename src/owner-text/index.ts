import { Effect, Layer } from "effect"
import { Unavailable } from "../core/schema/errors.ts"
import { OwnerText } from "../core/services/owner-text.ts"
import type { OwnerTexts } from "../core/services/owner-text.ts"
import { importModule } from "../modules.ts"
import { style } from "./es/index.ts"

const styles: Readonly<Record<string, string>> = { es: style }

const missing = (language: string, name: string) =>
  new Unavailable({ needs: `the texts of \`${name}\` in \`${language}\``, says: "this build of mstack does not have them" })

/** The texts of one language. Only the group that is asked for is loaded. */
export const ownerText = (language: string): Layer.Layer<OwnerText> =>
  Layer.succeed(OwnerText, {
    language,
    group: Effect.fnUntraced(function*<K extends keyof OwnerTexts>(name: K) {
      if (name === "style") {
        const its = styles[language]
        return its === undefined ? yield* missing(language, name) : its as OwnerTexts[K]
      }
      const module = importModule(`owner-text/${language}/${name}`)
      if (module === undefined) return yield* missing(language, name)
      return (yield* Effect.promise(() => module)).default as OwnerTexts[K]
    })
  })
