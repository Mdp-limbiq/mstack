import { Effect } from "effect"
import { join } from "node:path"
import { Place } from "../core/program/place.ts"
import type { ProjectName } from "../core/schema/ids.ts"
import { readYamlFile, yamlFiles } from "../core/schema/machine/index.ts"
import type { Chat, ProjectEntry } from "../core/schema/machine/index.ts"
import { Files } from "../core/services/platform.ts"

/** A project of this computer or of a server, with the chat that is registered for it. */
export interface Watched {
  readonly name: ProjectName
  readonly path: string
  readonly host: string | null
  readonly controller: string | undefined
  readonly chat: Pick<Chat, "tool" | "id"> | undefined
}

/** The chat of a controller's folder. One that cannot be read stops nothing: its project is read again in a moment. */
const chatOf = Effect.fnUntraced(function*({ controller, name }: ProjectEntry) {
  if (controller === null) return undefined
  const path = join(controller, "controller.yaml")
  return yield* Effect.gen(function*() {
    const text = yield* (yield* Files).readIfThere(path)
    if (text === undefined) return undefined
    const { chat } = yield* Effect.fromResult(readYamlFile(yamlFiles.controller, text))
    return chat === undefined || chat === null ? undefined : { tool: chat.tool, id: chat.id }
  }).pipe(
    Effect.catch((error) => Effect.as(Effect.logWarning(`${name}: the chat of ${path} cannot be read: ${error.message}`), undefined))
  )
})

/** The projects of `~/.mstack/projects.yaml` as they are now. */
export const readWatched = Effect.gen(function*() {
  const { mstackHome } = yield* Place
  const text = yield* (yield* Files).readIfThere(join(mstackHome, "projects.yaml"))
  if (text === undefined) return []
  const { projects } = yield* Effect.fromResult(readYamlFile(yamlFiles.projects, text))
  const files = yield* Files
  // The one that a program finds: it follows the links, and the page of a project is named after its path
  const pathOf = ({ host, path }: ProjectEntry) =>
    host === null ? Effect.catch(files.real(path), () => Effect.succeed(path)) : Effect.succeed(path)
  return yield* Effect.forEach(projects, (one) =>
    Effect.map(Effect.all([chatOf(one), pathOf(one)]), ([chat, path]): Watched => ({
      name: one.name,
      path,
      host: one.host,
      controller: one.controller ?? undefined,
      chat
    })))
})
