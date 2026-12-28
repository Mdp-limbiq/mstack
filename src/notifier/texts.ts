import { Effect, Schema } from "effect"
import { join } from "node:path"
import type { Project } from "../core/program/place.ts"
import { parseYaml } from "../core/schema/codec.ts"
import { OwnerText } from "../core/services/owner-text.ts"
import type { OwnerTexts } from "../core/services/owner-text.ts"
import { Files } from "../core/services/platform.ts"
import { ownerText } from "../owner-text/index.ts"

/** Of a project that is here. A server says it only with its answer, and there is one language today. */
export const languageOf = Effect.fnUntraced(function*(project: Project | undefined) {
  if (project === undefined || project.host !== null) return "es"
  const text = yield* (yield* Files).readIfThere(join(project.path, ".mstack", "records", "project.yaml"))
  const value = yield* Effect.fromResult(parseYaml(text ?? ""))
  return Schema.is(Schema.Struct({ owner_language: Schema.String }))(value) ? value.owner_language : "es"
}, Effect.orElseSucceed(() => "es"))

/** For what is said to the owner with no store of the project at hand. */
export const textsOf = Effect.fnUntraced(function*<K extends keyof OwnerTexts>(name: K, project: Project | undefined) {
  const group = Effect.flatMap(OwnerText, (its) => its.group(name))
  return yield* group.pipe(
    Effect.provide(ownerText(yield* languageOf(project))),
    // The sentence in another language is worth more than none
    Effect.catch(() => Effect.provide(group, ownerText("es")))
  )
})
