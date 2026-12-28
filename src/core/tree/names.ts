import { Effect } from "effect"
import { join } from "node:path"
import type { Where } from "./folder.ts"

// On a disk that does not tell capitals apart, as the one of macOS, two names of git can be one file of the folder.

/** What two paths have in common when they are the same file in that folder. */
export type SameFile = (path: string) => string

export const sameFileIn = ({ files }: Where, folder: string) =>
  Effect.map(files.info(join(folder, ".GIT")), (info): SameFile =>
    info === undefined ? (path) => path : (path) => path.normalize("NFC").toLowerCase())

/** The name that these paths have for the file that is found under a path, or undefined. */
export const namesOf = (sameFile: SameFile, paths: Iterable<string>) => {
  const all = new Map<string, string>()
  const exact = new Set(paths)
  for (const path of exact) all.set(sameFile(path), path)
  return {
    of: (path: string) => exact.has(path) ? path : all.get(sameFile(path)),
    isFolder: (path: string) => {
      const start = sameFile(`${path}/`)
      return [...all.keys()].some((one) => one.startsWith(start))
    }
  }
}
export type Names = ReturnType<typeof namesOf>
