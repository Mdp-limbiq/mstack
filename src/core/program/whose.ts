import { Effect } from "effect"
import { Refused } from "../schema/errors.ts"
import type { Caller } from "./caller.ts"
import { everyProgram } from "./contract.ts"
import { chatRegisteredIn } from "./find-place.ts"
import { Place } from "./place.ts"
import type { ControllerFolder, Project } from "./place.ts"

const bare = (path: string) => path.replace(/(?<=.)\/+$/, "")

/**
 * A project of the folder of this chat. A portfolio only reads the ones whose row does not name its folder: the controller
 * is another one, or the row was left with none because another row of the same project has it. The folder knows which one
 * each has: a project that was named by its path may come without it.
 */
export const isIts = ({ folder, isPortfolio, projects }: ControllerFolder, project: Project): boolean =>
  projects.some(({ controller, host, path }) =>
    bare(path) === bare(project.path) && host === project.host && (!isPortfolio || controller === folder))

export const notIts = ({ controller, name }: Project) =>
  new Refused({
    rule: everyProgram.notYours,
    says: `This chat is not the controller of ${name}${controller === undefined ? "" : `, whose folder is ${controller}`}`,
    satisfy: "It may read there, and what the owner says about it is said in that chat. If this one has to be its controller, run `mstack controller here` from here with that project"
  })

/**
 * For what any chat may write in a project that has no controller, as `init`. It has one when a chat is registered in the
 * folder that a row of it names: `init` itself writes the row and the folder, and nobody is registered there until later.
 */
export const refuseTaken = Effect.fnUntraced(function*({ host, path }: Pick<Project, "path" | "host">, caller: Caller) {
  if (caller._tag !== "Chat" && caller._tag !== "Controller") return
  const mine = caller._tag === "Chat" ? caller.chats : [{ tool: caller.tool, id: caller.chat }]
  const rows = (yield* (yield* Place).projects).filter((one) => bare(one.path) === bare(path) && one.host === host)
  for (const row of rows) {
    const chat = row.controller === undefined ? undefined : yield* chatRegisteredIn(row.controller)
    if (chat !== undefined && !mine.some(({ id, tool }) => tool === chat.tool && id === chat.id)) return yield* notIts(row)
  }
})
