import { Effect } from "effect"
import { dirname } from "node:path"
import { Files } from "../../core/services/platform.ts"

export const hasFolder = Effect.fnUntraced(function*(path: string) {
  const files = yield* Files
  return (yield* files.real(path).pipe(Effect.flatMap(files.info), Effect.orElseSucceed(() => undefined)))?.kind === "folder"
})

/** Its path, and the folders above it that are not there, the ones above first. */
export const foldersMissing = Effect.fnUntraced(function*(path: string) {
  const missing: Array<string> = []
  for (let at = path; !(yield* hasFolder(at)); at = dirname(at)) missing.unshift(at)
  return missing
})

export const removeIfEmpty = Effect.fnUntraced(function*(folder: string) {
  const files = yield* Files
  const names = yield* files.list(folder).pipe(Effect.orElseSucceed(() => undefined))
  if (names?.length === 0) yield* files.remove(folder)
})
