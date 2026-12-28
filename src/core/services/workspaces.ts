import { Context } from "effect"
import type { Effect } from "effect"
import type { Address } from "../schema/address.ts"
import type { ChangeName, Commit } from "../schema/ids.ts"
import type { TreeError } from "./tree.ts"

export interface WorkspaceState {
  readonly folder: string
  readonly head: Commit
  /** With the ones that git does not know. One that ends in `/` is a repository of its own, and no save has what is in it. */
  readonly uncommitted: ReadonlyArray<string>
}

/**
 * The clones where the roles work, `.mstack/workspaces/`. Implemented by A5, `src/core/workspaces`.
 *
 * A folder that a role can write has its own git settings, and they name programs. So what is read there is asked for
 * inside dsh's sandbox, and its commits arrive as a bundle.
 */
export class Workspaces extends Context.Service<Workspaces, {
  /** Where it is, or will be. A writer's is of its change; a CTO, architect and the like have `_<address>`. */
  readonly folderOf: (address: Address) => string
  /** A clone at `from`, with the branch `change/<name>` and what `prepare` made. Doing it again changes nothing. */
  readonly make: (change: ChangeName, from: Commit) => Effect.Effect<string, TreeError>
  /** The branch of a change in the caller's own folder, for `open --self`. */
  readonly branchIn: (address: Address, change: ChangeName, from: Commit) => Effect.Effect<string, TreeError>
  /** `base/` and `branch/`, at the exact commits. New each time. */
  readonly makeForReview: (
    address: Address,
    commits: { readonly base: Commit; readonly branch: Commit }
  ) => Effect.Effect<string, TreeError>
  /** The folder of a role with no change, at the base of now. It stays as it is while it holds a change of theirs. */
  readonly bringUpToDate: (address: Address) => Effect.Effect<string, TreeError>
  readonly look: (folder: string) => Effect.Effect<WorkspaceState, TreeError>
  /** Takes the commits of a change into `refs/mstack/changes/<name>` of the project. */
  readonly take: (change: ChangeName, folder: string) => Effect.Effect<Commit, TreeError>
  /** With what is not committed, under `refs/mstack/saves/<name>` or `refs/mstack/abandoned/<name>`. */
  readonly save: (name: string, folder: string, under?: "saves" | "abandoned") => Effect.Effect<Commit, TreeError>
  /** Refuses with `not-saved` when it holds something that was not saved. */
  readonly remove: (folder: string) => Effect.Effect<void, TreeError>
  /** After a cut: a lock that nobody holds goes, and a clone that was left halfway is made again. */
  readonly repair: Effect.Effect<void, TreeError>
}>()("mstack/Workspaces") {}
