import { Effect } from "effect"
import { Place } from "../../core/program/place.ts"

/** The projects of this call: the one of the folder, or with `all` the ones of this chat. With one it is the same. */
export const projectsOf = Effect.fnUntraced(function*(all: boolean) {
  const place = yield* Place
  const its = all ? ((yield* place.controller)?.projects ?? []) : []
  return its.length > 1 ? its : [yield* place.project]
})
