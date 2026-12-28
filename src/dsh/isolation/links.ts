import { closeSync, openSync, readdirSync, readlinkSync, readSync, realpathSync, statSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import type { Place } from "./denied.ts"

// Who keeps their settings in a folder of their own (stow and the like) has only links in `~/.aws` or `~/.codex`. What
// they lead to is the secret, and it has a second name that is in no place of the list.

/** The path of each link that a path goes through. `at` has no link in it, so `..` is what the system would do. */
export const linksOf = (path: string): ReadonlyArray<string> => {
  const links: Array<string> = []
  const left = path.split("/")
  let at = "/"
  // The system gives up before this
  while (left.length > 0 && links.length < 100) {
    const name = left.shift()!
    const next = join(at, name)
    let to: string | undefined
    try {
      to = name === ".." ? undefined : readlinkSync(next)
    } catch {
      // It is not a link
    }
    if (to === undefined) at = next
    else {
      links.push(next)
      if (to.startsWith("/")) at = "/"
      left.unshift(...to.split("/"))
    }
  }
  return links
}

// ---------------------------------------------------------------- what is in a folder

const cannotLook = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"])
/** What this process cannot look at, a role cannot either: for them it is as if it were not there. */
const orNothing = <T>(look: () => T): T | undefined => {
  try {
    return look()
  } catch (error) {
    if (cannotLook.has((error as NodeJS.ErrnoException).code ?? "")) return undefined
    throw error
  }
}

/** What there is at the end of a path. */
export const seen = (path: string) => orNothing(() => statSync(path))

interface Inside {
  readonly stamp: string
  readonly names: ReadonlyArray<string>
  readonly folders: ReadonlyArray<string>
  readonly links: ReadonlyArray<string>
}
const nothing: Inside = { stamp: "", names: [], folders: [], links: [] }
/** This is asked before each read, and `~/.claude` can have thousands of folders: one is read again only if it changed. */
const known = new Map<string, Inside>()

const inside = (folder: string): Inside =>
  orNothing(() => {
    const { ctimeMs, ctimeNs, dev, ino } = statSync(folder, { bigint: true })
    const stamp = `${dev}:${ino}:${ctimeNs}`
    const before = known.get(folder)
    if (before?.stamp === stamp) return before
    const all = readdirSync(folder, { withFileTypes: true })
    const paths = (which: typeof all) => which.map(({ name }) => join(folder, name))
    const now: Inside = {
      stamp,
      names: paths(all),
      folders: paths(all.filter((each) => each.isDirectory())),
      links: paths(all.filter((each) => each.isSymbolicLink()))
    }
    // Some disks count the time in big steps, and a second change in the same step would not be seen
    if (Date.now() - Number(ctimeMs) > 2000) known.set(folder, now)
    return now
  }) ?? nothing

const begins = (path: string, start: string) => basename(path).toLowerCase().startsWith(basename(start).toLowerCase())

/** What there is now of each place. Of a file, also what somebody left beside it with its name and something more. */
export const existing = (places: ReadonlyArray<Place>): ReadonlyArray<string> =>
  places.flatMap(({ kind, path }) =>
    kind === "file"
      ? inside(dirname(path)).names.filter((each) => begins(each, path))
      : seen(path) === undefined ? [] : [path]
  )

// ---------------------------------------------------------------- where the links lead

const isUnder = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith("/") ? folder : `${folder}/`)
const covers = (place: Place, path: string) =>
  place.kind === "file" ? dirname(path) === dirname(place.path) && begins(path, place.path) : isUnder(path, place.path)

/** How a program begins: a script, one of Linux, and the ones of a Mac. */
const programs = ["2321", "7f454c46", "cffaedfe", "cefaedfe", "cafebabe"]
const isProgram = (file: string): boolean => {
  const start = Buffer.alloc(4)
  let open: number
  try {
    open = openSync(file, "r")
  } catch {
    return false
  }
  try {
    readSync(open, start, 0, 4, 0)
  } finally {
    closeSync(open)
  }
  return programs.some((each) => start.toString("hex").startsWith(each))
}

/**
 * Where the links inside the places lead, when it is out of them. Three things stay open by their own name, because a
 * role needs them and they are not the secret: what is not of the owner, such as the certificates of the system; a
 * program, such as the python of a virtual environment; and a folder that has one of `needed` in it.
 */
export const linkedOut = (places: ReadonlyArray<Place>, needed: ReadonlyArray<string>): ReadonlyArray<Place> => {
  const found: Array<Place> = []
  const follow = (link: string): void => {
    let path: string
    try {
      path = realpathSync.native(link)
    } catch {
      return
    }
    if ([...places, ...found].some((place) => covers(place, path))) return
    const what = seen(path)
    if (what === undefined || what.uid !== process.getuid?.()) return
    if (what.isDirectory() ? needed.some((each) => isUnder(each, path)) : what.isFile() && isProgram(path)) return
    found.push({ path, kind: "linked" })
    if (what.isDirectory()) look(path)
  }
  const look = (folder: string): void => {
    const { folders, links } = inside(folder)
    links.forEach(follow)
    folders.forEach(look)
  }
  for (const { kind, path } of places) {
    if (kind === "file") inside(dirname(path)).links.filter((each) => begins(each, path)).forEach(follow)
    else look(path)
  }
  return found
}
