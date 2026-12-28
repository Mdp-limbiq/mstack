import { Result } from "effect"
import { readFileSync, realpathSync, statSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { parseYaml } from "../../core/schema/codec.ts"
import { existing, linkedOut, linksOf } from "./links.ts"

// The one list of what is closed to the roles, and how a path is compared with it. The four pieces read it at each call,
// so a folder that the owner makes later is closed too. They run inside dsh and dsh asks them without waiting, so this
// has no Effect.

/** Of the owner's home. */
const folders = [
  ".mstack/credentials",
  ".mstack/keys",
  ".ssh",
  ".aws",
  ".gnupg",
  ".config/gh",
  ".config/gcloud",
  ".azure",
  ".kube",
  ".codex",
  ".claude",
  "Library/Keychains",
  // The open sessions of the browsers
  "Library/Safari",
  "Library/Cookies",
  "Library/Application Support/Google/Chrome",
  "Library/Application Support/BraveSoftware",
  "Library/Application Support/Microsoft Edge",
  "Library/Application Support/Arc",
  "Library/Application Support/Firefox",
  ".config/google-chrome",
  ".mozilla"
]
const files = [
  ".netrc",
  ".npmrc",
  ".docker/config.json",
  ".git-credentials",
  ".config/git/credentials",
  ".claude.json",
  ".pypirc",
  ".cargo/credentials.toml"
]
/** The keys of a dsh, in its own home. */
const keysOfDsh = ".credentials.yaml"
/**
 * What a dsh writes of its sessions, in its own home: the log of each one, with what a role read, thought and answered,
 * and what dsh keeps of each log to list them. No role needs its own, so they are closed to all of them. dsh writes
 * them itself, and what the owner runs reads them: `mstack session show`, the digest and the cleanup have no sandbox.
 */
const sessionsOfDsh = ["sessions", "storages"]

/** One list of a file of `~/.mstack`. Nothing else of it is read: one that is wrong in another thing still says what to close. */
const listIn = (home: string, name: string, key: string): ReadonlyArray<unknown> => {
  let text = ""
  try {
    text = readFileSync(join(home, ".mstack", name), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const list = (Result.getOrThrow(parseYaml(text)) as Readonly<Record<string, unknown>> | null)?.[key]
  return Array.isArray(list) ? list : []
}

/** The folder of each project of this computer. */
const projectsOf = (home: string): ReadonlyArray<string> =>
  listIn(home, "projects.yaml", "projects").map((each) => (each as { readonly path?: unknown } | null)?.path).filter((path) => typeof path === "string")

/** The files of tokens of the providers' programs. mstack writes that list from the inventories of all the projects, and it only adds. */
export const closedFiles = (home: string): ReadonlyArray<string> =>
  listIn(home, "closed.yaml", "files").filter((path) => typeof path === "string").filter((path) => path.startsWith("~/")).map((path) => path.slice(2))

export interface Place {
  /** As the disk writes it. What does not exist yet keeps the name that it has here. */
  readonly path: string
  /**
   * Of a file, what begins with its name is closed too: who writes it puts the new one beside it first. `linked` is a
   * file or a folder where a link of a place leads, and only that is closed.
   */
  readonly kind: "folder" | "file" | "linked"
}

const realOrSoon = (path: string): string => {
  try {
    return realpathSync.native(path)
  } catch {
    const above = dirname(path)
    return above === path ? path : join(realOrSoon(above), basename(path))
  }
}

/** The list, for the home and the dsh of this process. */
export const secretPlaces = (
  env: Readonly<Record<string, string | undefined>> = process.env
): ReadonlyArray<Place> => {
  const home = env["HOME"] ?? homedir()
  const own = env["DSH_HOME"]
  const projects = projectsOf(home)
  // One that is a link is closed here and where it leads: a new file is put beside the link
  const place = (kind: Place["kind"]) => (path: string): ReadonlyArray<Place> => {
    const asked = resolve(home, path)
    return [join(realOrSoon(dirname(asked)), basename(asked)), realOrSoon(asked)].map((path) => ({ path, kind }))
  }
  // The dsh that is running may be in no project of the list yet
  const homesOfDsh = [
    join(home, ".dsh"),
    ...(own === undefined ? [] : [own]),
    ...projects.map((project) => join(project, ".mstack", "host"))
  ]
  const keys = homesOfDsh.map((folder) => join(folder, keysOfDsh))
  const all = [...folders.flatMap(place("folder")), ...[...files, ...keys, ...closedFiles(home)].flatMap(place("file"))]
  const named = [...new Map(all.map((each) => [each.path, each])).values()]
  const needed = [home, tmpdir(), process.cwd(), process.execPath, import.meta.dirname, ...homesOfDsh, ...projects].map(realOrSoon)
  // Only dsh writes in them, so no link is looked for inside: they are thousands of folders, and this is made at each command
  const sessions = homesOfDsh.flatMap((folder) => sessionsOfDsh.map((name) => join(folder, name))).flatMap(place("folder"))
  const closed = [...named, ...linkedOut(named, needed), ...sessions]
  return [...new Map(closed.map((each) => [each.path, each])).values()]
}

/**
 * The list for what asks many times: dsh waits while it is made, and a home with thousands of folders takes some
 * hundredths of a second. It is used again for twenty times what it took, so making it takes a twentieth of the time.
 */
export const heldPlaces = (make: () => ReadonlyArray<Place> = secretPlaces, now: () => number = () => performance.now()) => {
  let held: { readonly places: ReadonlyArray<Place>; readonly until: number } | undefined
  return (): ReadonlyArray<Place> => {
    const start = now()
    if (held !== undefined && start < held.until) return held.places
    const places = make()
    const end = now()
    held = { places, until: end + 20 * (end - start) }
    return places
  }
}

// ---------------------------------------------------------------- comparing

/** What makes two paths the same thing. The name is not enough: a Mac also has all of a disk under other names. */
const identity = (path: string): string | undefined => {
  try {
    const found = statSync(path, { bigint: true, throwIfNoEntry: false })
    return found && `${found.dev}:${found.ino}`
  } catch {
    // Whoever cannot look at it cannot read it either
    return undefined
  }
}

/** A path and what is above it, up to the root. */
const upwards = (path: string): ReadonlyArray<string> => {
  const above = dirname(path)
  return above === path ? [path] : [path, ...upwards(above)]
}

const identities = (paths: ReadonlyArray<string>) =>
  new Set(paths.map(identity).filter((each) => each !== undefined))

/** Other roots from where a Mac shows the same files. */
const otherRoots = ["/System/Volumes/Data", "/.nofollow"]

/** Linux: the environment and the memory of a process, dsh among them, are files here. The shell has its own `/proc`. */
const processes = /^\/proc(\/(\d+|self|thread-self)(\/|$)|$)/

const cannotTell = "nobody can say where it is"
const closed = "it is closed to the roles"

/**
 * Why a path cannot be read, or undefined. `path` goes in as it was asked, and absolute: `..` after a link is not what
 * its text says, and only the system knows where it leads. Each link on the way counts, and not only the end.
 */
export const whyNotRead = (path: string, places: ReadonlyArray<Place> = secretPlaces()): string | undefined => {
  if (processes.test(resolve(path))) return closed
  if (identity(path) === undefined) return undefined
  let real: string
  try {
    real = realpathSync.native(path)
  } catch {
    // It opens, and has no path: `/.vol/<disk>/<number>` on a Mac
    return cannotTell
  }
  const own = identities(places.map((place) => place.path))
  const beside = places.filter(({ kind }) => kind === "file")
    .map((place) => ({ folder: identity(dirname(place.path)), name: basename(place.path).toLowerCase() }))
  const inside = [real, ...linksOf(path)].some((step) => {
    if (processes.test(step)) return true
    if (upwards(step).some((each) => own.has(identity(each) ?? ""))) return true
    const folder = identity(dirname(step))
    const name = basename(step).toLowerCase()
    return folder !== undefined && beside.some((file) => file.folder === folder && name.startsWith(file.name))
  })
  return inside ? closed : undefined
}

/** The same for a search, which also reaches what is below. */
export const whyNotSearch = (path: string, places: ReadonlyArray<Place> = secretPlaces()): string | undefined => {
  const reason = whyNotRead(path, places)
  if (reason !== undefined) return reason
  const own = identity(path)
  if (own === undefined) return undefined
  const above = new Set(existing(places).flatMap((each) => ["", ...otherRoots].flatMap((root) => upwards(root + each))))
  return identities([...above]).has(own)
    ? "something inside it is closed to the roles. Search in a folder that has nothing of the owner"
    : undefined
}
