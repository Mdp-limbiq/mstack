import { Context } from "effect"
import type { Effect } from "effect"
import type { Unavailable } from "../schema/errors.ts"
import type { Commit, Suite, TreeKey } from "../schema/ids.ts"
import type { MstackYaml } from "../schema/records/mstack-yaml.ts"
import type { CheckResultRow } from "../schema/tables/index.ts"
import type { RecordsError } from "./records.ts"

export type TreeError = RecordsError | Unavailable

// ---------------------------------------------------------------- trees and the base

export interface CheckYaml {
  readonly source: "base" | "first" | "own"
  readonly yaml: MstackYaml
}

export type MergeWithBase =
  | { readonly _tag: "Clean"; readonly base: Commit; readonly tree: Commit }
  | { readonly _tag: "Conflict"; readonly base: Commit; readonly files: ReadonlyArray<string> }

export type Published =
  | { readonly _tag: "Moved" }
  /** The base is not where it was. Build again. */
  | { readonly _tag: "BaseMoved"; readonly base: Commit }
  /**
   * Nothing was touched. Files with edits of a person in the project's folder, or a file of git that says what is not
   * finished there: `.git/MERGE_HEAD`, `.git/rebase-merge`, a lock.
   */
  | { readonly _tag: "InTheWay"; readonly files: ReadonlyArray<string> }

/** Trees with no checkout, and the only way to move the base. Implemented by A6, `src/core/tree`. */
export class Tree extends Context.Service<Tree, {
  /** The commit of the base branch of `mstack.yaml`. */
  readonly base: Effect.Effect<Commit, TreeError>
  /** The commit merged with the base of this moment. */
  readonly withBase: (commit: Commit) => Effect.Effect<MergeWithBase, TreeError>
  /** Files that two commits change in the same lines. */
  readonly meet: (a: Commit, b: Commit) => Effect.Effect<ReadonlyArray<string>, TreeError>
  /** What a check result belongs to. */
  readonly key: (tree: Commit, suite: Suite, selected?: CheckYaml) => Effect.Effect<TreeKey, TreeError>
  /** Moves the base only from the commit that is expected. Runs `beforeAdvance` just before Git writes. */
  readonly publish: (from: Commit, to: Commit, beforeAdvance?: Effect.Effect<void, TreeError>) => Effect.Effect<Published, TreeError>
  /** Recovers a cut `publish`. An ancestor of the base is already published and does not need `beforeAdvance`. */
  readonly finishPublish: (from: Commit, to: Commit, beforeAdvance?: Effect.Effect<void, TreeError>) => Effect.Effect<
    Published | { readonly _tag: "Halfway"; readonly files: ReadonlyArray<string> },
    TreeError
  >
}>()("mstack/Tree") {}

// ---------------------------------------------------------------- checks

export interface CheckOrder {
  readonly commit: Commit
  readonly suite: Suite
  /** Runs it even if that tree passed. */
  readonly again?: boolean
  /** An address, `supervisor` or `owner`. */
  readonly asked_by: string
  /** Its tree already has the base in it, as the one of a batch. The full checks then do not merge it. */
  readonly merged?: boolean
  /** Each reviewed commit must qualify for the first checks, even when the combined diff is smaller. */
  readonly members?: ReadonlyArray<Commit>
  /** A trial of the commit's commands, never a result for a submission or the queue. */
  readonly own?: boolean
}

export type Checked =
  | {
    readonly _tag: "Ended"
    readonly key: TreeKey
    readonly row: CheckResultRow
    /** It had passed before, and nothing ran. */
    readonly before: boolean
    /** When it failed, the last 40 lines. */
    readonly tail: string | undefined
  }
  /** The full checks have no tree to run on. */
  | { readonly _tag: "Conflict"; readonly base: Commit; readonly files: ReadonlyArray<string> }

/** Runs of the project's command. Implemented by A6, `src/core/tree`. */
export class Checks extends Context.Service<Checks, {
  /**
   * Waits for a place, runs it in a folder of its own, and once more if it fails. Interrupting it leaves the attempt as
   * `interrupted`. Refuses with `changed-files` when the command changed what git tracks.
   */
  readonly run: (order: CheckOrder) => Effect.Effect<Checked, TreeError>
  /** The last attempt that was not interrupted. */
  readonly last: (key: TreeKey, suite: Suite) => Effect.Effect<CheckResultRow | undefined, Unavailable>
  /** The folder with what `prepare` made for the inputs of that commit. Makes it if nobody did. Nobody writes in it. */
  readonly prepared: (commit: Commit) => Effect.Effect<string | undefined, TreeError>
}>()("mstack/Checks") {}

// ---------------------------------------------------------------- the sandbox

export interface Confined {
  readonly program: string
  readonly args: ReadonlyArray<string>
}

/**
 * dsh's own sandbox, for a command of mstack that touches what a role wrote. It gives the command that has to be started,
 * and starts nothing. Implemented by A7, `src/dsh/roles`. It is there only inside dsh, so whoever needs it takes it with
 * `Effect.serviceOption`: `check` in a shell says that it runs without one, and `Workspaces` does not read the folder.
 */
export class Sandbox extends Context.Service<Sandbox, {
  /** It writes only in these folders and in the temporary ones. `Unavailable` when this system cannot hold the rule. */
  readonly confine: (
    command: readonly [string, ...Array<string>],
    folders: readonly [string, ...Array<string>]
  ) => Effect.Effect<Confined, Unavailable>
}>()("mstack/Sandbox") {}
