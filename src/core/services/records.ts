import { Context } from "effect"
import type { Effect } from "effect"
import type { Refused } from "../schema/errors.ts"
import type { Commit } from "../schema/ids.ts"
import type { RecordKindName, RecordKinds } from "../schema/records/index.ts"
import type { DecisionLogRow } from "../schema/records/logs.ts"
import type { Brought } from "../schema/records/brought.ts"
import type { Settings } from "../schema/settings.ts"
import type { MstackYaml } from "../schema/records/mstack-yaml.ts"
import type { RecordOf } from "../schema/records/record.ts"
import type { FileFailed, GitError } from "./platform.ts"

/** A record that is there and is not valid is `Refused`. The rest is that git or the disk could not. */
export type RecordsError = Refused | GitError | FileFailed

export type ValueOf<K extends RecordKindName> = RecordOf<RecordKinds[K]["header"]["Type"]>

export interface KeptRecord<K extends RecordKindName = RecordKindName> {
  readonly kind: K
  /** The name of its file. Empty for the kinds that have only one. */
  readonly id: string
  readonly path: string
  readonly text: string
  readonly value: ValueOf<K>
}

export type NewRecord = {
  readonly [K in RecordKindName]: {
    readonly kind: K
    readonly id: string
    /** The one that was read, or 0 for a new one. The written one has the next. */
    readonly rev: number
    /** Whole. Its own `rev` is not looked at. */
    readonly value: ValueOf<K>
    /** Of `record put`: the text given is the whole header. Without it, the keys that no program knows stay as they were. */
    readonly whole?: true
  }
}[RecordKindName]

export interface RecordName {
  readonly kind: RecordKindName
  readonly id: string
}

/** One that is taken out. It stays in the history of the branch. */
export interface Removal {
  readonly kind: RecordKindName
  readonly id: string
  /** The one that was read. */
  readonly rev: number
}

/** What a write was decided from: the commit that was read first, and the kinds that were looked at. */
export interface ReadAt {
  readonly commit: Commit
  readonly kinds: ReadonlyArray<RecordKindName>
}

export interface Written {
  readonly commit: Commit
  readonly records: ReadonlyArray<{ readonly kind: RecordKindName; readonly id: string; readonly rev: number }>
}

export interface WriteOrder extends Partial<Brought> {
  readonly records?: ReadonlyArray<NewRecord>
  readonly removes?: ReadonlyArray<Removal>
  readonly log?: ReadonlyArray<DecisionLogRow>
  readonly read?: ReadAt
  /** The subject of the commit. */
  readonly message: string
  /** Who does it: an address, or a program. */
  readonly by: string
}

export interface RecordProblem {
  /** Its path in the branch of records, or the file of the product that breaks a rule. */
  readonly record: string
  readonly refused: Refused
}

/**
 * The branch `mstack/records` of the project. Implemented by A3, `src/core/records`.
 *
 * It holds a record to its schema and its rules, to its `rev`, and to the rest of the records. Who may write which one
 * is held by `record put`, because the other programs write records that their caller could not.
 */
export class Records extends Context.Service<Records, {
  /** The commit of the branch now. Two reads with the same one saw the same. */
  readonly commit: Effect.Effect<Commit, RecordsError>
  /** Undefined when there is none. */
  readonly find: <K extends RecordKindName>(kind: K, id?: string) => Effect.Effect<KeptRecord<K> | undefined, RecordsError>
  /** The same, and refuses with `no-such-record`. */
  readonly get: <K extends RecordKindName>(kind: K, id?: string) => Effect.Effect<KeptRecord<K>, RecordsError>
  /** By id. One that is not valid is left out, and `check` says it. */
  readonly list: <K extends RecordKindName>(kind: K) => Effect.Effect<ReadonlyArray<KeptRecord<K>>, RecordsError>
  /** What a record was, from now back: one for each time that it was written. One that cannot be read any more is left out. */
  readonly history: <K extends RecordKindName>(kind: K, id?: string) => Effect.Effect<ReadonlyArray<KeptRecord<K>>, RecordsError>
  /** The unique write of a record revision and the other records in that same snapshot. */
  readonly atRevision: <K extends RecordKindName>(kind: K, id: string, rev: number) => Effect.Effect<{
    readonly record: KeptRecord<K>
    readonly find: <P extends RecordKindName>(kind: P, id: string) => Effect.Effect<KeptRecord<P> | undefined, RecordsError>
  } | undefined, RecordsError>
  /** Who wrote some records since another one was written last, one line for each time, from now back. */
  readonly writtenSince: (last: RecordName, others: ReadonlyArray<RecordName>) => Effect.Effect<ReadonlyArray<RecordName & { readonly by: string }>, RecordsError>
  readonly decisionLog: Effect.Effect<ReadonlyArray<DecisionLogRow>, RecordsError>
  /** What came from production, as it was added. */
  readonly measures: Effect.Effect<Brought["measures"], RecordsError>
  readonly bills: Effect.Effect<Brought["bills"], RecordsError>
  readonly notices: Effect.Effect<Brought["notices"], RecordsError>
  /**
   * All of it in one commit, or nothing. Refuses with `other-rev` when somebody wrote one of them meanwhile. A write of
   * others in other records is not in the way: it tries again on top of it. With `read`, it is refused in the same way when
   * any record of those kinds was written, or is new, after that commit.
   */
  readonly write: (one: WriteOrder) => Effect.Effect<Written, RecordsError>
  /**
   * The same, of what `make` gives, that reads what is there while nobody else of mstack can write: for who adds to a file to
   * which many add at once. Undefined when `make` gives it: there is nothing to write. `make` never writes by itself.
   */
  readonly writeFrom: <E, R>(make: Effect.Effect<WriteOrder | undefined, E, R>) => Effect.Effect<Written | undefined, E | RecordsError, R>
  /**
   * Every problem of the records, and of the project's rules over its code: the one of the base, or of a commit or a tree that
   * did not enter yet.
   */
  readonly check: (code?: string) => Effect.Effect<ReadonlyArray<RecordProblem>, GitError | FileFailed>
  /** The settings of the base, shared across calls. */
  readonly settings: Effect.Effect<Settings & { readonly ignored?: ReadonlyArray<string> }, RecordsError>
  /** `mstack.yaml` as it is in the base, or in another commit. */
  readonly mstackYaml: (commit?: string) => Effect.Effect<MstackYaml, RecordsError>
}>()("mstack/Records") {}
