import { Effect } from "effect"
import type { Caller } from "../program/caller.ts"
import { Place } from "../program/place.ts"
import type { Project } from "../program/place.ts"
import { isIts, notIts } from "../program/whose.ts"

/**
 * A chat is the controller of the projects of its folder. The caller only says that it is registered there, so with
 * `--project` it could write for another project, or for one of a portfolio that got a controller of its own. On a server
 * there is no such folder: it was looked at before the command left.
 */
export const refuseIfNotYours = Effect.fnUntraced(function*(caller: Caller) {
  if (caller._tag !== "Controller") return
  const place = yield* Place
  const folder = yield* place.controller
  if (folder === undefined) return
  const project = yield* place.project
  if (isIts(folder, project)) return
  return yield* notIts(project)
})

/** Whether what this caller says closes what waits in a project. Who asks for others, such as the notifier, closes nothing. */
export const closesIn = Effect.fnUntraced(function*(caller: Caller) {
  const folder = yield* (yield* Place).controller
  return (project: Project): boolean =>
    caller._tag === "Chat" ? false : caller._tag !== "Controller" || folder === undefined || isIts(folder, project)
})

/** In the place of the program that closes it, for a chat that would be refused. */
export const closedElsewhere = ({ controller }: Project): string =>
  `only the chat that is registered${controller === undefined ? " for this project" : ` in ${controller}`} closes it`
