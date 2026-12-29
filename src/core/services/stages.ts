import { Context } from "effect"
import type { Effect } from "effect"
import type { Address } from "../schema/address.ts"
import type { Refused, Unavailable } from "../schema/errors.ts"
import type { ChangeName, Commit, Level, Time } from "../schema/ids.ts"
import type { ReviewScope } from "../schema/records/review.ts"
import type { Stage } from "../schema/stages.ts"
import type {
  ApprovalRow,
  BatchMemberRow,
  ChangeRow,
  CheckResultRow,
  DirectionRow,
  ReviewRow,
  SubmissionRow
} from "../schema/tables/index.ts"
import type { Files } from "./platform.ts"
import type { Records, RecordsError } from "./records.ts"
import type { NewMessage, ProjectWrites, Store } from "./store.ts"
import type { Tree } from "./tree.ts"

/** The checks of the last submission: `failed` is after the second try. */
export type ChecksNow = "none" | "running" | "passed" | "failed"

export interface ReviewRuling {
  readonly direction: DirectionRow
  readonly failed: SubmissionRow
  readonly text: string
  readonly findingIds: ReadonlyArray<string>
}

export type ReviewResolution =
  | { readonly state: "held"; readonly at: Time; readonly canRule: boolean; readonly round: number }
  | { readonly state: "ruled"; readonly ruling: ReviewRuling; readonly round: number }
  | { readonly state: "confirming"; readonly ruling: ReviewRuling; readonly round: number }

/** Everything that decides the stage of a change. It is read once, and a stage only looks at it. */
export interface ChangeFacts {
  readonly change: ChangeRow
  readonly level: Level
  readonly highRisk?: boolean
  readonly submittedDanger?: boolean
  /** Danger paths in the last submission that still need an architecture. */
  readonly architectureDue?: ReadonlyArray<string>
  /** The project has quick checks. Without them, the full ones open the review. */
  readonly hasQuick: boolean
  /** Oldest first, like every list here. */
  readonly submissions: ReadonlyArray<SubmissionRow>
  readonly last: SubmissionRow | undefined
  readonly quick: ChecksNow
  readonly full: ChecksNow
  /** Every attempt on the two keys of the last submission. */
  readonly attempts: ReadonlyArray<CheckResultRow>
  /** Of all the submissions. */
  readonly reviews: ReadonlyArray<ReviewRow>
  readonly directions: ReadonlyArray<DirectionRow>
  readonly reviewResolution?: ReviewResolution
  readonly approvals: ReadonlyArray<ApprovalRow>
  readonly batches: ReadonlyArray<BatchMemberRow>
}

/**
 * One file for each stage: `src/core/stages/<name>.ts`, that ends with `export default stage({ … })`. It is found by its
 * name (`modulesIn("core/stages", Stage.literals)`). They are looked at in the order of `Stage`, and the first one that
 * holds is the stage.
 */
export interface StageFile {
  readonly name: Stage
  readonly holds: (facts: ChangeFacts) => boolean
  /** Since when, for `status`. */
  readonly since: (facts: ChangeFacts) => Time
  /** What is sent when a change enters it, or stays in it and `before` had other facts. An empty list is nothing. */
  readonly announces?: (
    now: ChangeFacts,
    before: { readonly stage: Stage; readonly facts: ChangeFacts }
  ) => Effect.Effect<ReadonlyArray<NewMessage>, RecordsError | Unavailable, Store | Records | Tree | Files>
}

export const stage = (one: StageFile): StageFile => one

export interface ChangeNow {
  readonly stage: Stage
  readonly since: Time
  /** The address of who owes the next step, or null. */
  readonly owes: Address | null
  readonly facts: ChangeFacts
  /** One more than the reviews that failed. */
  readonly round: number
  /** What the next review reads. */
  readonly scope: ReviewScope
  /** The commit that passed before the last one, when only the difference with it has to be read. */
  readonly passed: Commit | undefined
}

/** Implemented by A5, `src/core/stages`. */
export class Stages extends Context.Service<Stages, {
  /** Refuses with `no-such-change`. */
  readonly of: (change: ChangeName, tx?: ProjectWrites) => Effect.Effect<ChangeNow, RecordsError | Unavailable>
  /** Every change that has not ended. */
  readonly open: Effect.Effect<ReadonlyArray<ChangeNow>, RecordsError | Unavailable>
  /**
   * Runs `body` inside a transaction, compares the stage before and after, and writes the messages of the new one in the
   * same transaction. `submit`, `check`, `review`, `direct` and `merge` write only through it, and send none of those
   * messages themselves.
   */
  readonly announce: <A, E, R>(
    tx: ProjectWrites,
    change: ChangeName,
    body: Effect.Effect<A, E, R>
  ) => Effect.Effect<{ readonly result: A; readonly now: ChangeNow }, E | Refused | RecordsError | Unavailable, R>
  /** The CTO of its line. The general CTO for what the documenter writes. */
  readonly ctoOf: (change: Pick<ChangeRow, "line" | "writer">) => Effect.Effect<Address, RecordsError>
}>()("mstack/Stages") {}
