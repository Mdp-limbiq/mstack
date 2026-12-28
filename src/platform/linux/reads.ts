import { Effect } from "effect"
import { readdir, readFile, readlink } from "node:fs/promises"

/**
 * What Linux tells of itself, that is all in files. A test gives other ones, with the text that a server has. Undefined, or
 * no names, when it is not there or it is not of this user: a process may end between the list and the read.
 */
export interface Reads {
  readonly text: (path: string) => Effect.Effect<string | undefined>
  readonly names: (folder: string) => Effect.Effect<ReadonlyArray<string>>
  /** Where a link leads, as it is written in it. */
  readonly link: (path: string) => Effect.Effect<string | undefined>
}

export const systemReads: Reads = {
  text: (path) => Effect.promise(() => readFile(path, "utf8").catch(() => undefined)),
  names: (folder) => Effect.promise(() => readdir(folder).catch(() => [])),
  link: (path) => Effect.promise(() => readlink(path).catch(() => undefined))
}
