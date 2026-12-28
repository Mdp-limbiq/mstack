import { Context, Schema } from "effect"
import type { Duration, Effect, Redacted, Scope, Stream } from "effect"
import type { Unavailable } from "../schema/errors.ts"

// The operating system, as the rest of mstack sees it. Nothing outside src/platform names a system.
//
//   Processes  src/platform/process.ts   written by A1
//   Git        src/platform/git.ts       written by A1
//   Files      src/platform/files.ts     written by A1
//   Locks      src/platform/sqlite.ts    written by A1
//   Platform   src/platform/macos/ (B8) and src/platform/linux/ (C2): only what differs from one system to another

// ---------------------------------------------------------------- processes

export interface RunOptions {
  readonly cwd?: string
  /** Added to the environment, or the whole of it with `cleanEnv`. */
  readonly env?: Readonly<Record<string, string>>
  readonly cleanEnv?: boolean
  /** Standard input, byte for byte. Without it, standard input is closed; see `StartOptions` for a program that is started. */
  readonly stdin?: string | Uint8Array
  /** When it passes, the whole group is ended and the error is `Unavailable`. */
  readonly timeout?: Duration.Input
  /** Output over this many bytes is a `Unavailable`. 64 MiB when nobody says. */
  readonly maxOutput?: number
}

export interface RunResult {
  /** 128 plus the number of the signal, when a signal ended it. */
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

/** A pid alone says nothing after a restart: another process may have it now. */
export interface ProcessId {
  readonly pid: number
  /** As the system gives it, compared only for being equal. */
  readonly startedAt: string
}

export interface FoundProcess extends ProcessId {
  readonly group: number
  readonly command: string
}

export interface MarkedProcess extends FoundProcess {
  /** What the variable has: whose it is. */
  readonly value: string
}

/** Standard input stays open for `write` only without `stdin`, `logTo` and `outlives`. With any of them it is closed. */
export interface StartOptions extends RunOptions {
  /** How long after asking it to end the group is killed. 5 seconds when nobody says. */
  readonly endAfter?: Duration.Input
  /** Both outputs are appended here, and then `stdout` and `stderr` are empty. */
  readonly logTo?: string
  /** It goes on when the scope closes. For what a hook or `supervise` leaves running. */
  readonly outlives?: boolean
}

/**
 * Both outputs have to be read until they end, or `logTo` used: a program that prints more than a pipe holds (64 KB)
 * stops there until somebody reads it.
 */
export interface RunningProcess extends ProcessId {
  readonly group: number
  readonly stdout: Stream.Stream<Uint8Array, Unavailable>
  readonly stderr: Stream.Stream<Uint8Array, Unavailable>
  /** Ends when it does. 128 plus the number of the signal, when a signal ended it. */
  readonly exitCode: Effect.Effect<number, Unavailable>
  readonly write: (bytes: string | Uint8Array) => Effect.Effect<void, Unavailable>
  readonly end: Effect.Effect<void>
}

/** Implemented by A1, `src/platform/process.ts`. */
export class Processes extends Context.Service<Processes, {
  /** Runs it to its end. An exit code that is not 0 is a result and not an error. */
  readonly run: (
    program: string,
    args: ReadonlyArray<string>,
    options?: RunOptions
  ) => Effect.Effect<RunResult, Unavailable>
  /** Leads its own group. Closing the scope ends the whole group, unless it `outlives`. */
  readonly start: (
    program: string,
    args: ReadonlyArray<string>,
    options?: StartOptions
  ) => Effect.Effect<RunningProcess, Unavailable, Scope.Scope>
  /** Undefined when no process has that pid. */
  readonly identify: (pid: number) => Effect.Effect<FoundProcess | undefined, Unavailable>
  /** True only when the pid is alive with the same start time. */
  readonly isAlive: (id: ProcessId) => Effect.Effect<boolean, Unavailable>
  /** Ends the group of that process, and kills what is left after `endAfter`. Does nothing if its start time is another. */
  readonly endGroup: (id: ProcessId, endAfter?: Duration.Input) => Effect.Effect<boolean, Unavailable>
  /**
   * The processes of this user with `name=value` in their environment, or `name` with any value. A value with a space is
   * `Unavailable`, here and when a program starts with it in `MSTACK_SESSION`: a Mac does not say where it ends.
   *
   * A Mac hides the environment of its own programs (`sh`, `bash`, `sleep`). The `sh -c` that mstack starts is found all
   * the same. For what a role left, see `orphansIn`.
   */
  readonly withMarker: (name: string, value?: string) => Effect.Effect<ReadonlyArray<MarkedProcess>, Unavailable>
  /** The processes of this user with no living parent whose working folder is `folder` or is inside it. */
  readonly orphansIn: (folder: string) => Effect.Effect<ReadonlyArray<FoundProcess>, Unavailable>
  /** The ones above a process, from its parent up. */
  readonly ancestors: (pid: number) => Effect.Effect<ReadonlyArray<FoundProcess>, Unavailable>
  /** Memory of a process and all below it, in bytes. */
  readonly treeMemory: (pid: number) => Effect.Effect<number, Unavailable>
  /**
   * The most that `treeMemory` gave, looked at every second or every `every` until the scope closes. What it gives back is
   * read at any time. What admission reserves for the next run of the checks comes from here.
   */
  readonly watchPeakMemory: (
    pid: number,
    every?: Duration.Input
  ) => Effect.Effect<Effect.Effect<number>, never, Scope.Scope>
  /** Where a program of the PATH is, or undefined. */
  readonly which: (program: string) => Effect.Effect<string | undefined>
}>()("mstack/Processes") {}

// ---------------------------------------------------------------- git

/** Git answered that no. `stderr` has no password or token in it. */
export class GitRefused extends Schema.TaggedError<GitRefused>()("GitRefused", {
  command: Schema.String,
  exitCode: Schema.Int,
  stderr: Schema.String
}) {
  override get message() {
    return `git ${this.command} ended with ${this.exitCode}: ${this.stderr}`
  }
}

export type GitError = GitRefused | Unavailable

/** With what it signs in at a remote. Without it, as the user of the computer does: see `infrastructure/git-host.ts`. */
export type GitEnv = Readonly<Record<string, string>>

export type MergedTree =
  | { readonly _tag: "Clean"; readonly tree: string }
  | { readonly _tag: "Conflict"; readonly files: ReadonlyArray<string> }

export interface CommitIdentity {
  readonly name: string
  readonly email: string
}

export interface CommitTree {
  readonly tree: string
  readonly parents: ReadonlyArray<string>
  readonly message: string
  readonly author: CommitIdentity
}

/** One file of a tree. `content: null` removes it, and with a `path` that ends in `/` it removes the folder and all of it. */
export interface TreeEdit {
  readonly path: string
  readonly content: string | Uint8Array | null
}

export interface ChangedFile {
  readonly path: string
  /** Of git: A, M, D, T, or R for one that was moved. */
  readonly status: string
  readonly from?: string
}

export interface CommitInfo {
  readonly commit: string
  readonly tree: string
  readonly parents: ReadonlyArray<string>
  readonly subject: string
  readonly body: string
  /** ISO 8601 UTC. */
  readonly at: string
}

/**
 * Implemented by A1, `src/platform/git.ts`. `repo` is the project's folder.
 *
 * It is never called with a folder that a role can write: such a folder has its own `.git/config`, and git runs the
 * commands that it names. What has to be read there goes through `Workspaces`.
 */
export class Git extends Context.Service<Git, {
  /** Any other command of git. Prefer the methods below. An exit code that is not 0 is `GitRefused`. */
  readonly run: (repo: string, args: ReadonlyArray<string>, options?: RunOptions) => Effect.Effect<string, GitError>
  /** The folder of the repository that holds `path`, or undefined. */
  readonly root: (path: string) => Effect.Effect<string | undefined, Unavailable>
  /** The commit of a name, or undefined when there is none. */
  readonly resolve: (repo: string, name: string) => Effect.Effect<string | undefined, GitError>
  readonly treeOf: (repo: string, commit: string) => Effect.Effect<string, GitError>
  readonly commit: (repo: string, name: string) => Effect.Effect<CommitInfo, GitError>
  /** Newest first. `range` as in `a..b`. */
  readonly log: (repo: string, range: string, options?: {
    readonly paths?: ReadonlyArray<string>
    readonly limit?: number
    readonly firstParent?: boolean
  }) => Effect.Effect<ReadonlyArray<CommitInfo>, GitError>
  readonly isAncestor: (repo: string, older: string, newer: string) => Effect.Effect<boolean, GitError>
  readonly mergeBase: (repo: string, a: string, b: string) => Effect.Effect<string | undefined, GitError>
  /** Merges in memory: no checkout, no index, no commit. */
  readonly mergeTree: (repo: string, ours: string, theirs: string) => Effect.Effect<MergedTree, GitError>
  readonly commitTree: (repo: string, commit: CommitTree) => Effect.Effect<string, GitError>
  /** A new tree from another one with some files changed, with no checkout. `from: null` starts empty. */
  readonly editTree: (repo: string, from: string | null, edits: ReadonlyArray<TreeEdit>) => Effect.Effect<string, GitError>
  /** The tree of a commit less some paths: the key of a check. One that ends in `/` is a folder. One that is not there is nothing. */
  readonly treeWithout: (repo: string, commit: string, paths: ReadonlyArray<string>) => Effect.Effect<string, GitError>
  /** A branch with a history of its own, as `mstack/records`. Gives its commit, or undefined when the branch is there already. */
  readonly createOrphanBranch: (repo: string, branch: string, first: {
    readonly files: ReadonlyArray<TreeEdit>
    readonly message: string
    readonly author: CommitIdentity
  }) => Effect.Effect<string | undefined, GitError>
  /** Checks a branch out in a folder of its own. Gives that folder, or the one where it is checked out already. */
  readonly addWorktree: (repo: string, branch: string, folder: string) => Effect.Effect<string, GitError>
  /** Writes commits in a file, less the ones that `without` reaches. Only where no role can write. */
  readonly createBundle: (
    repo: string,
    file: string,
    refs: ReadonlyArray<string>,
    without?: ReadonlyArray<string>
  ) => Effect.Effect<void, GitError>
  /** Moves a ref only from the commit that is expected. False when it is on another one. `null` is "it does not exist". */
  readonly updateRef: (
    repo: string,
    ref: string,
    to: string | null,
    expected: string | null
  ) => Effect.Effect<boolean, GitError>
  /** Refs under a prefix, with their commit and the date of it. */
  readonly refs: (
    repo: string,
    prefix: string
  ) => Effect.Effect<ReadonlyArray<{ readonly ref: string; readonly commit: string; readonly at: string }>, GitError>
  readonly changedFiles: (repo: string, from: string, to: string) => Effect.Effect<ReadonlyArray<ChangedFile>, GitError>
  /** The text of the patch. `context: 0` is what compares two patches when one was rebased. */
  readonly diff: (repo: string, from: string, to: string, options?: {
    readonly context?: number
    readonly paths?: ReadonlyArray<string>
  }) => Effect.Effect<string, GitError>
  /** The files of a tree under a path, as paths from its root. */
  readonly listFiles: (repo: string, commit: string, path?: string) => Effect.Effect<ReadonlyArray<string>, GitError>
  /** Of a text. In a file that is not UTF-8, what cannot be read is replaced. Undefined when it is not in that commit. */
  readonly readFile: (repo: string, commit: string, path: string) => Effect.Effect<string | undefined, GitError>
  /** Of any file, as it is. */
  readonly readFileBytes: (repo: string, commit: string, path: string) => Effect.Effect<Uint8Array | undefined, GitError>
  /** Where a branch is checked out, or undefined. */
  readonly checkedOutAt: (repo: string, branch: string) => Effect.Effect<string | undefined, GitError>
  readonly currentBranch: (repo: string) => Effect.Effect<string | undefined, GitError>
  /**
   * Files that changed and were not committed, with the ones git does not know. Not the ones that it was told not to look at
   * (`skip-worktree`, `assume-unchanged`), so this alone does not say that a file can be written over.
   */
  readonly dirtyFiles: (repo: string) => Effect.Effect<ReadonlyArray<string>, GitError>
  /** `merge --ff-only` where the base is checked out. What a person edited in other files stays. */
  readonly fastForward: (repo: string, to: string) => Effect.Effect<
    { readonly _tag: "Moved" } | { readonly _tag: "InTheWay"; readonly files: ReadonlyArray<string> },
    GitError
  >
  /** `git clone --local --no-checkout`, and its only remote is `from`. */
  readonly cloneLocal: (from: string, to: string) => Effect.Effect<void, GitError>
  /** Only for a clone that mstack has just made and that no role has touched. */
  readonly checkout: (repo: string, commit: string, options?: { readonly newBranch?: string }) => Effect.Effect<
    void,
    GitError
  >
  /** Takes a bundle or a repository into refs of this one. */
  readonly fetch: (repo: string, from: string, refspecs: ReadonlyArray<string>, env?: GitEnv) => Effect.Effect<void, GitError>
  readonly push: (repo: string, remote: string, refspec: string, env?: GitEnv) => Effect.Effect<void, GitError>
}>()("mstack/Git") {}

// ---------------------------------------------------------------- files

/** `NotFound`, `Exists` and `NoPermission` are told apart because callers decide on them. */
export class FileFailed extends Schema.TaggedError<FileFailed>()("FileFailed", {
  path: Schema.String,
  reason: Schema.Literals(["NotFound", "Exists", "NoPermission", "Other"]),
  why: Schema.String
}) {
  override get message() {
    return `${this.path}: ${this.why}`
  }
}

export interface FileInfo {
  readonly kind: "file" | "folder" | "link" | "other"
  readonly size: number
  /** ISO 8601 UTC. */
  readonly modifiedAt: string
  readonly mode: number
}

/** Implemented by A1, `src/platform/files.ts`. Every path is absolute. */
export class Files extends Context.Service<Files, {
  readonly read: (path: string) => Effect.Effect<string, FileFailed>
  readonly readBytes: (path: string) => Effect.Effect<Uint8Array, FileFailed>
  /** Undefined when it is not there. */
  readonly readIfThere: (path: string) => Effect.Effect<string | undefined, FileFailed>
  /** The last lines, without reading the whole file. */
  readonly tail: (path: string, lines: number) => Effect.Effect<string, FileFailed>
  /** Another name in the same folder, fsync, rename. Makes the folder. Mode 0600 when nobody says. */
  readonly write: (path: string, content: string | Uint8Array, mode?: number) => Effect.Effect<void, FileFailed>
  /**
   * The only way to write a key or a sign-in. Its folder gets mode 0700 and has to be a folder of this user, not a link.
   * The file is always a new one with mode 0600 that takes the place of the old: whoever had that one open sees nothing.
   */
  readonly writeSecret: (path: string, secret: Redacted.Redacted<string>) => Effect.Effect<void, FileFailed>
  /**
   * Undefined when it is not there. `NoPermission` when it is not a normal file of this user with mode 0600: somebody
   * else may have read it or put it there. A link is not followed.
   */
  readonly readSecret: (path: string) => Effect.Effect<Redacted.Redacted<string> | undefined, FileFailed>
  /** `Exists` when the file is there. */
  readonly create: (path: string, content: string | Uint8Array, mode?: number) => Effect.Effect<void, FileFailed>
  /** One write at the end of the file, and fsync. */
  readonly append: (path: string, content: string) => Effect.Effect<void, FileFailed>
  readonly info: (path: string) => Effect.Effect<FileInfo | undefined, FileFailed>
  /** The names in a folder, sorted. */
  readonly list: (path: string) => Effect.Effect<ReadonlyArray<string>, FileFailed>
  readonly makeFolder: (path: string, mode?: number) => Effect.Effect<void, FileFailed>
  /** A file, or a folder with all of it. Nothing happens when it is not there. */
  readonly remove: (path: string) => Effect.Effect<void, FileFailed>
  readonly rename: (from: string, to: string) => Effect.Effect<void, FileFailed>
  /** The path with its links followed. */
  readonly real: (path: string) => Effect.Effect<string, FileFailed>
  /** A folder copied without its blocks where the disk can (`cp -c`, `--reflink`), and as usual where it cannot. */
  readonly copyFolder: (from: string, to: string) => Effect.Effect<void, FileFailed>
  /** A folder of the system's temporary one, removed when the scope closes. */
  readonly temporaryFolder: (prefix: string) => Effect.Effect<string, FileFailed, Scope.Scope>
}>()("mstack/Files") {}

// ---------------------------------------------------------------- locks

/** Another process holds it. */
export class Locked extends Schema.TaggedError<Locked>()("Locked", { path: Schema.String }) {
  override get message(): string {
    return `another process has ${this.path}`
  }
}

/** Implemented by A1, `src/platform/sqlite.ts`. The system frees the lock when the process dies, also with SIGKILL. */
export class Locks extends Context.Service<Locks, {
  /** Fails at once when another process has it. */
  readonly tryHold: (path: string) => Effect.Effect<void, Locked | Unavailable, Scope.Scope>
}>()("mstack/Locks") {}

// ---------------------------------------------------------------- what differs from one system to another

export interface MemoryNow {
  /** In bytes, as the next one. */
  readonly total: number
  /** What programs can still take without others being moved to disk: also what only holds copies of files. */
  readonly free: number
  /** `high` stops what is new. `some` only holds back a second check or `serve`: a Mac in normal use reports it. */
  readonly pressure: "none" | "some" | "high"
}

export interface LoadNow {
  readonly cores: number
  readonly lastMinute: number
}

/** What launchd or systemd keeps alive: one for each project, and the notifier. */
export interface ServiceUnit {
  /** `mstack@<project>`, or `com.mstack.<project>`: the platform makes the name. */
  readonly name: string
  readonly program: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly logPath: string
}

export interface ServiceState {
  readonly installed: boolean
  readonly running: boolean
  readonly pid?: number
}

/** Why the sandbox of dsh does not start on this computer, and what the owner calls to repair it. */
export interface SandboxLack {
  readonly says: string
  readonly fix: string
}

/** Implemented in `src/platform/macos/` by A1 and B8, and in `src/platform/linux/` by C2. */
export class Platform extends Context.Service<Platform, {
  readonly system: "macos" | "linux"
  /** The home of the user. Tests give another one. */
  readonly home: string
  /** `~/.mstack`. */
  readonly mstackHome: string
  /** Of the computer, as `America/Santiago`; `TZ` wins, so a server speaks the hours of the owner's Mac. */
  readonly timeZone: Effect.Effect<string>
  readonly memory: Effect.Effect<MemoryNow, Unavailable>
  readonly load: Effect.Effect<LoadNow, Unavailable>
  readonly pluggedIn: Effect.Effect<boolean, Unavailable>
  /** The computer does not sleep while the scope is open. Does nothing on a server. */
  readonly keepAwake: (why: string) => Effect.Effect<void, Unavailable, Scope.Scope>
  /** Undefined when nothing is missing. A Mac brings its sandbox, and on Linux it is bubblewrap: it is started once. */
  readonly sandbox: Effect.Effect<SandboxLack | undefined, Unavailable>
  /** False for a network folder, where SQLite cannot be trusted. */
  readonly isLocalDisk: (path: string) => Effect.Effect<boolean, Unavailable>
  /** The file that `install` would write, for the owner to see before. */
  readonly serviceFile: (unit: ServiceUnit) => Effect.Effect<{ readonly path: string; readonly content: string }, Unavailable>
  readonly installService: (unit: ServiceUnit) => Effect.Effect<void, Unavailable | FileFailed>
  readonly removeService: (name: string) => Effect.Effect<void, Unavailable | FileFailed>
  readonly startService: (name: string) => Effect.Effect<void, Unavailable>
  readonly stopService: (name: string) => Effect.Effect<void, Unavailable>
  readonly serviceState: (name: string) => Effect.Effect<ServiceState, Unavailable>
  /** Opens a page or a file for the owner. */
  readonly open: (target: string) => Effect.Effect<void, Unavailable>
}>()("mstack/Platform") {}
