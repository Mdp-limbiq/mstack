import { Effect, Layer } from "effect"
import { stat } from "node:fs/promises"
import { Git } from "../core/services/platform.ts"
import type { CommitInfo, CommitTree, GitEnv, MergedTree } from "../core/services/platform.ts"
import { ask, askForBytes, git, names, parts, refused } from "./git-command.ts"
import { addWorktree, createBundle, createOrphanBranch, treeWithout } from "./git-steps.ts"
import { editTree } from "./git-tree.ts"

const trimmed = (repo: string, args: ReadonlyArray<string>) => Effect.map(git(repo, args), (text) => text.trim())

/** A question that git answers with its exit code: 0 is yes and 1 is no. Any other one is a failure. */
const question = Effect.fnUntraced(function*(repo: string, args: ReadonlyArray<string>) {
  const { exitCode, stderr, stdout } = yield* ask(repo, args)
  if (exitCode === 0) return stdout.trim()
  return exitCode === 1 ? undefined : yield* refused(args[0]!, exitCode, stderr)
})

const resolve = (repo: string, name: string) =>
  Effect.andThen(
    names("rev-parse", [name]),
    question(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`])
  )

const fields = ["%H", "%T", "%P", "%s", "%b", "%ct"]

const log = Effect.fnUntraced(function*(repo: string, range: string, options: {
  readonly paths?: ReadonlyArray<string>
  readonly limit?: number
  readonly firstParent?: boolean
} = {}) {
  yield* names("log", [range])
  const answer = parts(
    yield* git(repo, [
      "log",
      "-z",
      `--format=tformat:${fields.join("%x00")}`,
      ...(options.limit === undefined ? [] : [`--max-count=${options.limit}`]),
      ...(options.firstParent ? ["--first-parent"] : []),
      range,
      "--",
      ...(options.paths ?? [])
    ])
  )
  const commits: Array<CommitInfo> = []
  for (let at = 0; at + fields.length <= answer.length; at += fields.length) {
    const [commit, tree, parents, subject, body, seconds] = answer.slice(at, at + fields.length)
    commits.push({
      commit: commit!,
      tree: tree!,
      parents: parents === "" ? [] : parents!.split(" "),
      subject: subject!,
      body: body!.trimEnd(),
      at: new Date(Number(seconds) * 1000).toISOString()
    })
  }
  return commits
})

const mergeTree = Effect.fnUntraced(function*(repo: string, ours: string, theirs: string) {
  yield* names("merge-tree", [ours, theirs])
  const { exitCode, stderr, stdout } = yield* ask(repo, [
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    "-z",
    ours,
    theirs
  ])
  const [tree, ...files] = parts(stdout)
  const merged: MergedTree | undefined = exitCode === 0
    ? { _tag: "Clean", tree: tree! }
    // It also ends with 1 for a name that does not exist, and then it prints no tree.
    : exitCode === 1 && tree !== undefined
    ? { _tag: "Conflict", files: [...new Set(files)].sort() }
    : undefined
  return merged ?? (yield* refused("merge-tree", exitCode, stderr))
})

const commitTree = Effect.fnUntraced(function*(repo: string, { author, message, parents, tree }: CommitTree) {
  yield* names("commit-tree", [tree, ...parents])
  const commit = yield* git(repo, ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent])], {
    // On standard input: a message is prose.
    stdin: message.endsWith("\n") ? message : `${message}\n`,
    env: {
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_COMMITTER_NAME: author.name,
      GIT_COMMITTER_EMAIL: author.email
    }
  })
  return commit.trim()
})

/** What a ref says, commit or not. */
const read = (repo: string, ref: string) => question(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", ref])

const updateRef = Effect.fnUntraced(function*(repo: string, ref: string, to: string | null, expected: string | null) {
  yield* names("update-ref", [ref, ...[to, expected].filter((name) => name !== null)])
  if (to === null && expected === null) return (yield* read(repo, ref)) === undefined
  const { exitCode, stderr } = yield* ask(repo, [
    "update-ref",
    "-m",
    "mstack",
    "--no-deref",
    ...(to === null ? ["-d", ref, expected!] : [ref, to, expected ?? ""])
  ])
  if (exitCode === 0) return true
  // Git gives the same code when another process has the ref locked, and then nothing says that it moved.
  const now = yield* read(repo, ref)
  const wanted = expected === null ? undefined : yield* read(repo, expected)
  return now === wanted ? yield* refused("update-ref", exitCode, stderr) : false
})

const refs = Effect.fnUntraced(function*(repo: string, prefix: string) {
  yield* names("for-each-ref", [prefix])
  const format = "%(refname)%00%(objectname)%00%(*objectname)%00%(creatordate:unix)"
  const lines = (yield* git(repo, ["for-each-ref", `--format=${format}`, prefix])).split("\n").filter(Boolean)
  return lines.map((line) => {
    const [ref, object, commitOfTag, seconds] = line.split("\0")
    return { ref: ref!, commit: commitOfTag || object!, at: new Date(Number(seconds) * 1000).toISOString() }
  })
})

const changedFiles = Effect.fnUntraced(function*(repo: string, from: string, to: string) {
  yield* names("diff-tree", [from, to])
  const answer = parts(yield* git(repo, ["diff-tree", "-r", "-z", "-M", "--name-status", from, to]))
  const files: Array<{ path: string; status: string; from?: string }> = []
  for (let at = 0; at < answer.length;) {
    const status = answer[at++]!.slice(0, 1)
    const first = answer[at++]!
    files.push(status === "R" ? { path: answer[at++]!, status, from: first } : { path: first, status })
  }
  return files
})

const readFileBytes = Effect.fnUntraced(function*(repo: string, commit: string, path: string) {
  yield* names("cat-file", [commit])
  const { exitCode, stderr, stdout } = yield* askForBytes(repo, ["cat-file", "--batch", "-z"], { stdin: `${commit}:${path}\0` })
  if (exitCode !== 0) return yield* refused("cat-file", exitCode, stderr)
  const end = stdout.indexOf("\n")
  if (/ blob \d+$/.test(stdout.toString("utf8", 0, end))) return stdout.subarray(end + 1, -1)
  if ((yield* resolve(repo, commit)) === undefined) return yield* refused("cat-file", 128, `there is no commit ${commit}`)
  return undefined
})

const checkedOutAt = (repo: string, branch: string) =>
  Effect.map(git(repo, ["worktree", "list", "--porcelain", "-z"]), (text) => {
    const places = text.split("\0\0").map((place) => place.split("\0"))
    const place = places.find((lines) =>
      lines.includes(`branch refs/heads/${branch}`) && !lines.some((line) => line.startsWith("prunable"))
    )
    return place?.find((line) => line.startsWith("worktree "))?.slice("worktree ".length)
  })

const dirtyFiles = (repo: string) =>
  Effect.map(
    git(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"]),
    (text) => parts(text).map((line) => line.slice(3))
  )

const fastForward = Effect.fnUntraced(function*(repo: string, to: string) {
  yield* names("merge", [to])
  const { exitCode, stderr } = yield* ask(repo, [
    "merge",
    "--ff-only",
    "--quiet",
    "--no-autostash",
    // Without it git writes over a file that it ignores, such as the settings that a person keeps out of the history.
    "--no-overwrite-ignore",
    to
  ])
  if (exitCode === 0) return { _tag: "Moved" } as const
  const files = stderr.split("\n").filter((line) => line.startsWith("\t")).map((line) => line.trim())
  return /would be overwritten|would lose untracked/.test(stderr) && files.length > 0
    ? { _tag: "InTheWay", files } as const
    : yield* refused("merge", exitCode, stderr)
})

const isFile = (path: string) => Effect.promise(() => stat(path).then((found) => found.isFile(), () => false))

const fetch = Effect.fnUntraced(function*(repo: string, from: string, refspecs: ReadonlyArray<string>, env: GitEnv = {}) {
  yield* names("fetch", [from, ...refspecs])
  yield* git(repo, [
    // A bundle was written by a role, so each object is looked at before it enters.
    ...((yield* isFile(from)) ? ["-c", "fetch.fsckObjects=true"] : []),
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-write-fetch-head",
    "--no-recurse-submodules",
    from,
    ...refspecs
  ], { env, timeout: "5 minutes" })
})

const root = (path: string) =>
  Effect.map(ask(path, ["rev-parse", "--show-toplevel"]), ({ exitCode, stdout }) =>
    exitCode === 0 ? stdout.replace(/\n$/, "") : undefined)

const service: Git["Service"] = {
  run: git,
  root,
  resolve,
  treeOf: (repo, commit) =>
    Effect.andThen(names("rev-parse", [commit]), trimmed(repo, ["rev-parse", "--verify", `${commit}^{tree}`])),
  commit: Effect.fnUntraced(function*(repo, name) {
    const [found] = yield* log(repo, name, { limit: 1 })
    return found ?? (yield* refused("log", 128, `there is no commit ${name}`))
  }),
  log,
  isAncestor: (repo, older, newer) =>
    Effect.andThen(
      names("merge-base", [older, newer]),
      Effect.map(question(repo, ["merge-base", "--is-ancestor", older, newer]), (answer) => answer !== undefined)
    ),
  mergeBase: (repo, a, b) => Effect.andThen(names("merge-base", [a, b]), question(repo, ["merge-base", a, b])),
  mergeTree,
  commitTree,
  editTree,
  treeWithout: (...args) => withService(treeWithout(...args)),
  createOrphanBranch: (...args) => withService(createOrphanBranch(...args)),
  addWorktree: (...args) => withService(addWorktree(...args)),
  createBundle: (...args) => withService(createBundle(...args)),
  updateRef,
  refs,
  changedFiles,
  diff: (repo, from, to, options = {}) =>
    Effect.andThen(
      names("diff-tree", [from, to]),
      git(repo, [
        "diff-tree",
        "-r",
        "-p",
        "-M",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        `--unified=${options.context ?? 3}`,
        from,
        to,
        "--",
        ...(options.paths ?? [])
      ])
    ),
  listFiles: (repo, commit, path) =>
    Effect.andThen(
      names("ls-tree", [commit]),
      Effect.map(
        git(repo, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", commit, ...(path ? ["--", path] : [])]),
        parts
      )
    ),
  readFile: (repo, commit, path) =>
    Effect.map(readFileBytes(repo, commit, path), (bytes) => bytes?.toString("utf8")),
  readFileBytes,
  checkedOutAt,
  currentBranch: (repo) => question(repo, ["symbolic-ref", "--short", "--quiet", "HEAD"]),
  dirtyFiles,
  fastForward,
  // With hard links, whoever can write in the clone could spoil an object of the project. With an empty template, no
  // hook that a person puts in each new repository gets in.
  cloneLocal: (from, to) =>
    Effect.andThen(
      names("clone", [from, to]),
      Effect.asVoid(
        git("/", [
          "clone",
          "--local",
          "--no-hardlinks",
          "--no-checkout",
          "--quiet",
          "--template=",
          "--origin",
          "origin",
          from,
          to
        ])
      )
    ),
  checkout: (repo, commit, options = {}) =>
    Effect.andThen(
      names("checkout", [commit, ...(options.newBranch === undefined ? [] : [options.newBranch])]),
      Effect.asVoid(git(repo, [
        "checkout",
        "--quiet",
        ...(options.newBranch === undefined ? ["--detach"] : ["--no-track", "-b", options.newBranch]),
        commit,
        "--"
      ]))
    ),
  fetch,
  push: (repo, remote, refspec, env = {}) =>
    Effect.andThen(
      names("push", [remote, refspec]),
      Effect.asVoid(git(repo, ["push", "--quiet", remote, refspec], { env, timeout: "5 minutes" }))
    )
}

const withService = Effect.provideService(Git, service)

export const layer = Layer.succeed(Git, service)
