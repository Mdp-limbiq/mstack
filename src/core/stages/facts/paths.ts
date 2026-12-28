import type { ChangedFile } from "../../services/platform.ts"

// The paths of `mstack.yaml` and of `touches`: a file, a folder, or a pattern. `*` is any name or a part of one, and `**`
// any number of folders.

const partsOf = (path: string) => path.trim().split("/").filter((part) => part !== "" && part !== ".")

/** From the root of the project, and in one way: `src//a.ts` and `./src/./a.ts` are `src/a.ts`. */
export const plainPath = (path: string): string => {
  const parts = partsOf(path)
  return parts.length === 0 ? "." : `${parts.join("/")}${path.trim().endsWith("/") ? "/" : ""}`
}

interface How {
  /** Stands for any number of the others. */
  readonly any: string
  readonly same: (a: string, b: string) => boolean
  /** One of the two has no more: what is left of each. */
  readonly ended: (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => boolean
}

/** Whether something is in both of two patterns. */
const meet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>, { any, ended, same }: How): boolean => {
  const known = new Map<number, boolean>()
  const from = (i: number, j: number): boolean => {
    const key = i * (b.length + 1) + j
    const before = known.get(key)
    if (before !== undefined) return before
    const found = i === a.length || j === b.length
      ? ended(a.slice(i), b.slice(j))
      : a[i] === any || b[j] === any
      ? from(i + 1, j) || from(i, j + 1)
      : same(a[i]!, b[j]!) && from(i + 1, j + 1)
    known.set(key, found)
    return found
  }
  return from(0, 0)
}

const namesMeet = (a: string, b: string) =>
  a === b || ((a.includes("*") || b.includes("*")) &&
    meet([...a], [...b], { any: "*", same: (one, other) => one === other, ended: (one, other) => [...one, ...other].every((left) => left === "*") }))

/** Of a file that is there. */
export const isInside = (file: string, path: string): boolean =>
  meet(partsOf(file), partsOf(path), { any: "**", same: namesMeet, ended: (_, left) => left.every((part) => part === "**") })

const isPattern = (path: string) => path.includes("*")
/** Nobody says if a path is a file or a folder. With a dot in its last name, a pattern does not look for anything in it. */
const mayHold = (path: string) => path.endsWith("/") || !(partsOf(path).at(-1) ?? "").slice(1).includes(".")

/** Whether both can name one same file: one is in the other, or a pattern reaches it. A folder that holds something dangerous touches it. */
export const pathsMeet = (a: string, b: string): boolean => {
  const holds = (path: string) => (!isPattern(a) && !isPattern(b)) || mayHold(path)
  return meet(partsOf(a), partsOf(b), {
    any: "**",
    same: namesMeet,
    ended: (leftOfA, leftOfB) => {
      const [isA, isB] = [leftOfA, leftOfB].map((left) => left.every((part) => part === "**"))
      return (isA && isB) || (isA ? holds(a) : holds(b))
    }
  })
}

/** The ones of `paths`, that somebody wrote, that meet one of `others`. */
export const thatMeet = (paths: ReadonlyArray<string>, others: ReadonlyArray<string>): ReadonlyArray<string> =>
  paths.filter((path) => others.some((other) => pathsMeet(path, other)))

/** Each file that a patch touches. One that was moved is two: it is no longer where it was. */
export const filesOf = (changed: ReadonlyArray<ChangedFile>): ReadonlyArray<string> =>
  changed.flatMap(({ from, path }) => (from === undefined ? [path] : [path, from]))

/** What a change of the kind `document` may touch. */
export const isDocument = (file: string, documents: ReadonlyArray<string> = []): boolean =>
  file.endsWith(".md") || ["docs", ...documents].some((path) => isInside(file, path))
