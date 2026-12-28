// Paths as an item and a change say them: from the root of the project, a file or a folder, that may end in `*`.

const plain = (path: string): string => path.trim().replace(/^\.\//, "").replace(/\/?\*+$/, "").replace(/\/+$/, "")

/** Whether two paths are one file, or one is a folder that holds the other. */
const meets = (a: string, b: string): boolean => a === b || a === "" || b === "" || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)

/** The ones of the first list that meet one of the second. */
export const pathsThatMeet = (some: ReadonlyArray<string>, others: ReadonlyArray<string>): ReadonlyArray<string> => {
  const theirs = others.map(plain)
  return some.filter((path) => theirs.some((other) => meets(plain(path), other)))
}
