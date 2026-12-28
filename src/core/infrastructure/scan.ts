import { Effect } from "effect"
import { join } from "node:path"
import { Refused, Unavailable } from "../schema/errors.ts"
import { sha256 } from "../schema/hash.ts"
import { findSecrets } from "../schema/secrets.ts"
import { Files, Git } from "../services/platform.ts"
import { plainPath } from "../stages/facts/paths.ts"
import { askInside, ownFolder } from "../workspaces/inside.ts"

// What looks like a secret in the files of a project, outside of the one file where a test key may be. A role can read all of
// its folder, so nothing closes one that is there. What is found is named by its file and its line, and never by its value.

export interface FoundInFile {
  readonly path: string
  /** For one of a commit, where it was in it. */
  readonly line: number
  readonly looksLike: string
  /** Of its line, so that the same one is known again when it moved. */
  readonly mark: string
}

interface Line {
  readonly path: string
  readonly line: number
  readonly content: string
}

/** How git is run where the files are: in the repository of the project, or closed in a folder that a role can write. */
type Run = (args: ReadonlyArray<string>) => Effect.Effect<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }, Unavailable>

/** Any line that `findSecrets` could stop at has one of these, and git looks for them faster. */
const maybe = "password|passwd|contrase|secret|token|key|bearer|basic|://[^/@ ]*@|(sk|rk)[-_]|AIza|GOCSPX|AKIA|ASIA|gh[opusr]_|github_pat_|glpat-|npm_|xox|whsec|eyJ"

const looked = Effect.fnUntraced(function*(run: Run, args: ReadonlyArray<string>) {
  let { exitCode, stderr, stdout } = yield* run(args)
  // A git that was built without them has the slower ones, and for this pattern they say the same
  if (exitCode > 1 && /Perl-compatible/i.test(stderr)) ({ exitCode, stderr, stdout } = yield* run(args.map((one) => one === "-P" ? "-E" : one)))
  // It ends with 1 when it found nothing
  if (exitCode === 0 || exitCode === 1 && args[0] === "grep") return stdout
  return yield* new Unavailable({ needs: `git ${args[0]}, to look for keys in the files`, says: stderr.trim().slice(-2000) || `it ended with ${exitCode}` })
})

const listed = (run: Run, ...args: ReadonlyArray<string>) => Effect.map(looked(run, args), (text) => [...new Set(text.split("\0"))].filter((path) => path !== ""))

const isTooMuch = (error: unknown) => error instanceof Unavailable && error.says.startsWith("it printed more than")
/** The arguments of a program have a limit. */
const together = 300

/** Some files at a time, and fewer when they are more than what a program may print. One that alone is more than that is left out. */
const inParts = (files: ReadonlyArray<string>, read: (some: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<Line>, Unavailable>, most = together): Effect.Effect<ReadonlyArray<Line>, Unavailable> =>
  Effect.gen(function*() {
    const lines: Array<Line> = []
    for (let at = 0; at < files.length; at += most) {
      const some = files.slice(at, at + most)
      const found = yield* read(some).pipe(
        Effect.catchIf(isTooMuch, () => some.length === 1 ? Effect.succeed([]) : inParts(some, read, Math.ceil(some.length / 2)))
      )
      for (const one of found) lines.push(one)
    }
    return lines
  })

/**
 * With `-a`: the attributes of a project can call any file a binary one, a lock file for example, and a real one may have a key
 * too. With `-P`: the expressions of the system take ten times as long, minutes for one big file.
 */
const grep = ["grep", "--no-color", "--no-column", "-a", "-z", "-n", "-i", "-P", "-e", maybe]

const linesOf = (stdout: string, before = ""): ReadonlyArray<Line> =>
  stdout.split("\n").flatMap((one) => {
    const [path, line, ...content] = one.split("\0")
    return line === undefined ? [] : [{ path: path!.slice(before.length), line: Number(line), content: content.join("\0") }]
  })

/** The lines that a patch adds, with the ones that a merge wrote and none of its sides had. */
export const addedLines = (patch: string): ReadonlyArray<Line> => {
  const added: Array<Line> = []
  let path = ""
  let line = 0
  let sides = 0
  for (const one of patch.split("\n")) {
    // What a file says begins always with a sign, so nothing in it can look like a header
    if (one.startsWith("diff ")) sides = 0
    else if (sides === 0 && one.startsWith("+++ ")) path = one.slice(4).replace(/^"?b\//, "").replace(/["\t]$/, "")
    else if (one.startsWith("@@")) {
      sides = one.match(/^@+/)![0].length - 1
      line = Number(one.match(/\+(\d+)/)?.[1] ?? 0)
    } else if (sides > 0) {
      const signs = one.slice(0, sides)
      if (signs.includes("-") || signs.startsWith("\\")) continue
      if (signs.includes("+")) added.push({ path, line, content: one.slice(sides) })
      line += 1
    }
  }
  return added
}

/** A line of a file that a tool made can be all of it, and to look at it whole takes the square of its length. */
const window = 4096
const shared = 512
const firstIn = (content: string) => {
  for (let at = 0; at === 0 || at + shared < content.length; at += window - shared) {
    const part = content.slice(at, at + window)
    // Half of a word could look like the beginning of a key
    const [found] = findSecrets(at === 0 ? part : part.replace(/^[A-Za-z0-9]+/, ""))
    if (found !== undefined) return found
  }
  return undefined
}

const secretsIn = (lines: ReadonlyArray<Line>, testKeys: string | null): ReadonlyArray<Line & FoundInFile> =>
  lines.flatMap((one) => {
    if (testKeys !== null && plainPath(testKeys) === one.path) return []
    const found = firstIn(one.content)
    return found === undefined ? [] : [{ ...one, looksLike: found.looksLike, mark: sha256(`${one.path}\0${one.content}`) }]
  })

/** The lines of all the files of a commit that could have one. */
const linesOfCommit = Effect.fnUntraced(function*(run: Run, commit: string) {
  const read = (some: ReadonlyArray<string>) => Effect.map(looked(run, [...grep, commit, "--", ...some]), (text) => linesOf(text, `${commit}:`))
  return yield* read([]).pipe(
    Effect.catchIf(isTooMuch, () => Effect.flatMap(listed(run, "ls-tree", "-r", "-z", "--name-only", "--full-tree", commit), (files) => inParts(files, read)))
  )
})

/** Without what a commit has already, in any file but the declared one: what may be there may be nowhere else. */
const notIn = Effect.fnUntraced(function*(run: Run, commit: string, found: ReadonlyArray<Line & FoundInFile>, testKeys: string | null) {
  if (found.length === 0) return []
  const there = new Set(secretsIn(yield* linesOfCommit(run, commit), testKeys).map(({ content }) => content))
  const seen = new Set<string>()
  return found.flatMap(({ content, line, looksLike, mark, path }): ReadonlyArray<FoundInFile> => {
    if (there.has(content) || seen.has(mark)) return []
    seen.add(mark)
    return [{ path, line, looksLike, mark }]
  })
})

/** What a person may have in the settings of git changes nothing of how it is read. `--text`, for the same as `-a`. */
const patchOf = ["--cc", "-p", "-U0", "--text", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/"]

/** The lines that some commits add. A file of which git would print too much is looked at as it is in `tip`. */
const linesAdded = Effect.fnUntraced(function*(run: Run, tip: string, commits: ReadonlyArray<string>) {
  const log = ["log", "--format=", "--no-renames"]
  const read = (some: ReadonlyArray<string>) => Effect.map(looked(run, [...log, ...patchOf, ...commits, "--", ...some]), addedLines)
  const whole = (path: string) => Effect.map(looked(run, [...grep, tip, "--", path]), (text) => linesOf(text, `${tip}:`))
  return yield* read([]).pipe(
    Effect.catchIf(isTooMuch, () =>
      Effect.flatMap(listed(run, ...log, "--cc", "--name-only", "-z", ...commits, "--"), (files) =>
        inParts(files, (some) => some.length === 1 ? Effect.catchIf(read(some), isTooMuch, () => whole(some[0]!)) : read(some))))
  )
})

const inProject = Effect.fnUntraced(function*(project: string) {
  const git = yield* Git
  return ((args) =>
    git.run(project, args).pipe(
      Effect.map((stdout) => ({ exitCode: 0, stdout, stderr: "" })),
      Effect.catch((error) => error._tag === "GitRefused" ? Effect.succeed({ exitCode: error.exitCode, stdout: "", stderr: error.stderr }) : Effect.fail(error))
    )) satisfies Run
})

/** In the commits of a change, also when a later one took it out: they enter the base with it, and stay there. */
export const secretsOfChange = Effect.fnUntraced(function*(project: string, { base, commit, testKeys }: { readonly base: string; readonly commit: string; readonly testKeys: string | null }) {
  const run = yield* inProject(project)
  return yield* notIn(run, base, secretsIn(yield* linesAdded(run, commit, [`${base}..${commit}`]), testKeys), testKeys)
})

/** In all the files of a commit of the project. */
export const secretsOfCommit = Effect.fnUntraced(function*(project: string, commit: string, testKeys: string | null) {
  const lines = yield* linesOfCommit(yield* inProject(project), commit)
  return secretsIn(lines, testKeys).map(({ line, looksLike, mark, path }): FoundInFile => ({ line, looksLike, mark, path }))
})

// ---------------------------------------------------------------- the folder of a role

/** A folder that git ignores with more files than this is what a tool brought or built. */
const mostIgnored = 2000

/** The files of one repository of the folder: its own, or one that somebody made or cloned inside of it. */
interface Loose {
  /** Where it is in the folder: nothing, or its path with a `/` at the end. */
  readonly at: string
  readonly files: ReadonlyArray<string>
}

/**
 * How git runs in each repository of the folder. It never goes from one into another, so each is asked for alone, as a folder
 * where nothing is committed: with the settings of the clone, and never the ones that it has.
 */
const insideOf = Effect.fnUntraced(function*(folder: string) {
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof askInside>>>()
  return (at: string): Run => (args) => {
    const nested = at === "" ? [] : ["-C", at, `--work-tree=${join(folder, at)}`]
    const env: Readonly<Record<string, string>> = at === "" ? {} : { GIT_INDEX_FILE: join(ownFolder(folder), "no-index") }
    return askInside(folder, ["--literal-pathspecs", ...nested, ...args], env).pipe(
      Effect.catchTag("FileFailed", (error) => Effect.fail(new Unavailable({ needs: folder, says: error.message }))),
      Effect.provide(context)
    )
  }
})

const isFolder = (path: string) => path.endsWith("/")

/** The files that no commit has as they are: the new ones, the changed ones and the ones that git ignores. */
const looseFiles = (runIn: (at: string) => Run, at: string, own: ReadonlyArray<string>): Effect.Effect<ReadonlyArray<Loose>, Unavailable> =>
  Effect.gen(function*() {
    const others = (...args: ReadonlyArray<string>) => listed(runIn(at), "ls-files", "-z", "--exclude-standard", "--others", ...args)
    // What git gives as a folder here has its own git
    const deeper = (paths: ReadonlyArray<string>) =>
      Effect.map(Effect.forEach(paths.filter(isFolder), (path) => looseFiles(runIn, `${at}${path}`, [])), (all) => all.flat())
    const files = [...own, ...yield* others()]
    const ignored = yield* others("--ignored", "--directory")
    const folders = ignored.filter(isFolder)
    const inside = folders.length === 0 ? [] : yield* others("--ignored")
    const small = yield* Effect.forEach(folders, (folder) =>
      Effect.gen(function*() {
        const its = inside.filter((path) => path.startsWith(folder))
        if (its.length > mostIgnored) return []
        const all = [{ at, files: its }, ...yield* deeper(its)]
        return all.reduce((count, one) => count + one.files.length, 0) > mostIgnored ? [] : all
      }))
    return [
      { at, files: [...new Set([...files, ...ignored, ...small.flat().flatMap((one) => one.at === at ? one.files : [])])].filter((path) => !isFolder(path)) },
      ...small.flat().filter((one) => one.at !== at),
      ...yield* deeper(files)
    ]
  })

/** In what a role has in its folder and the base does not, with the files that git ignores, as `.env`. */
export const secretsOfFolder = Effect.fnUntraced(function*(folder: string, { base, testKeys }: { readonly base: string; readonly testKeys: string | null }) {
  const files = yield* Files
  const runIn = yield* insideOf(folder)
  const run = runIn("")
  // A repository inside of it that somebody added to the commits is a line there, with none of its files
  const links = (yield* listed(run, "ls-files", "-z", "--stage")).filter((one) => one.startsWith("160000 ")).map((one) => `${one.slice(one.indexOf("\t") + 1)}/`)
  const there = yield* Effect.filter(links, (path) =>
    Effect.map(files.info(join(folder, path.slice(0, -1))), (info) => info?.kind === "folder")).pipe(
      Effect.catchTag("FileFailed", (error) => Effect.fail(new Unavailable({ needs: folder, says: error.message })))
    )
  const changed = yield* listed(run, "diff", "--name-only", "-z", "--no-renames", "--diff-filter=d", "--ignore-submodules", "HEAD", "--")
  const lines = [...yield* linesAdded(run, "HEAD", ["HEAD", "--branches", "--not", "--remotes=origin"])]
  for (const { at, files } of yield* looseFiles(runIn, "", [...changed, ...there])) {
    const found = yield* inParts(files, (some) => Effect.map(looked(runIn(at), [...grep, "--no-index", "--no-exclude-standard", "--", ...some]), linesOf))
    for (const one of found) lines.push({ ...one, path: `${at}${one.path}` })
  }
  return yield* notIn(run, `origin/${base}`, secretsIn(lines, testKeys), testKeys)
})

// ---------------------------------------------------------------- how it is said

export const sayFound = (found: ReadonlyArray<FoundInFile>) => {
  const said = found.slice(0, 20).map(({ line, looksLike, path }) => `line ${line} of ${path} has what looks like ${looksLike}`)
  return [...said, ...(found.length > 20 ? [`and ${found.length - 20} more`] : [])].join("; ")
}

/** `secret`: nobody hands over a change with one, nor from a folder that has one. */
export const refuseFound = (found: ReadonlyArray<FoundInFile>, testKeys: string | null) =>
  found.length === 0 ? undefined : new Refused({
    rule: "secret",
    says: sayFound(found),
    satisfy: `Take it out of the file and of your commits, the ones of your other branches too: \`git reset --soft\` to the base, and commit again. The product reads its secrets by name. ${
      testKeys === null ? "A test key goes in the one file that `test_keys` of the inventory of credentials names, and there is none yet" : `A test key goes in ${testKeys}, and nowhere else`
    }. If it was real, tell your CTO: it leaked, and runbooks/leak.md begins`
  })
