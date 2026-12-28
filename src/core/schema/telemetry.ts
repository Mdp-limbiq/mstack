import { createHmac } from "node:crypto"
import { Schema } from "effect"
import { wholeNames as programNames } from "../program/contracts/index.ts"
import { ExitCode } from "./errors.ts"
import { DutyKind, WaitsFor } from "./duties.ts"
import { canonical, sha256 } from "./hash.ts"
import { Amount, ChangeKind, Count, Day, Positive, Sha256, Suite, TeamRole } from "./ids.ts"
import { Architecture, ArchitectureKind } from "./records/architecture.ts"
import { ReviewScope } from "./records/review.ts"
import { CheckState } from "./tables/check-result.ts"
import { ReviewState } from "./tables/review.ts"

// What mstack says of itself, and that names nothing of a project.

// ---------------------------------------------------------------- the fingerprint of a failure

/** The class of an error, by its name. One that is not here is `Unknown`: its name could be of somebody else's code. */
export const failureClasses = [
  // Of mstack
  "Refused", "Misused", "Unavailable", "TimedOut",
  "AlreadyKept", "FileFailed", "GitRefused", "HostBusy", "LeaseTaken", "Locked", "NotOpen", "NotYet", "OtherText", "StoreIsNewer",
  // Of Effect
  "AsyncFiberError", "ConfigError", "CronParseError", "EncodingError", "ExceededCapacityError", "HttpClientError", "HttpServerError",
  "IllegalArgumentError", "MigrationError", "NdjsonError", "NoSuchElementError", "PlatformError", "SchemaError", "SqlError", "TimeoutError", "UnknownError",
  // Of the language
  "Error", "AggregateError", "EvalError", "RangeError", "ReferenceError", "SuppressedError", "SyntaxError", "TypeError", "URIError",
  "Unknown"
] as const
export const FailureClass = Schema.Literals(failureClasses)
export type FailureClass = typeof FailureClass.Type

/** By `_tag` and then by `name`, because the build shortens the names of the constructors. */
export const failureClassOf = (error: unknown): FailureClass => {
  if (error === null || typeof error !== "object") return "Unknown"
  const { _tag: tag, name } = error as { readonly _tag?: unknown; readonly name?: unknown }
  const known = tag ?? name
  return Schema.is(FailureClass)(known) ? known : "Unknown"
}

/**
 * `<path inside the package>:<line>:<column>`, such as `dist/parts/chunk-A1.mjs:3:120`. The form is not enough: who
 * makes one also looks for the path in the list of files of the package.
 */
export const Frame = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^dist(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+\.mjs:\d{1,9}:\d{1,9}$/, { expected: "a place in the code of mstack, such as dist/check.mjs:3:120" })),
  Schema.brand("Frame")
)
export type Frame = typeof Frame.Type

export const mostFrames = 5
export const Frames = Schema.Array(Frame).pipe(Schema.check(Schema.isMaxLength(mostFrames)))

/** A release of mstack. */
export const Version = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d{1,4}\.\d{1,4}\.\d{1,4}(-(alpha|beta|rc)\.\d{1,4})?$/, { expected: "a version, such as 2.0.0" })),
  Schema.brand("Version")
)
export type Version = typeof Version.Type

export const Fingerprint = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[0-9a-f]{64}$/, { expected: "a fingerprint: a sha256 in hexadecimal" })),
  Schema.brand("Fingerprint")
)
export type Fingerprint = typeof Fingerprint.Type

export interface FailureParts {
  readonly program: string
  readonly version: Version
  readonly class: FailureClass
  readonly frames: ReadonlyArray<Frame>
}

/** The sha256 of the four, in this order. */
export const fingerprintOf = (failure: FailureParts): Fingerprint =>
  Fingerprint.make(sha256(canonical([failure.program, failure.version, failure.class, failure.frames])))

// ---------------------------------------------------------------- the project

/** Made once and kept in `machine.db`. It is never printed, and never leaves the owner's computer. */
export const Salt = Schema.String.pipe(Schema.check(Schema.isPattern(/^[0-9a-f]{64}$/, { expected: "32 bytes in hexadecimal" })), Schema.brand("Salt"))
export type Salt = typeof Salt.Type

export const ProjectHash = Schema.String.pipe(Schema.check(Schema.isPattern(/^p-[0-9a-f]{12}$/, { expected: "p- and 12 hexadecimal digits" })), Schema.brand("ProjectHash"))
export type ProjectHash = typeof ProjectHash.Type

export const projectHash = (salt: Salt, path: string): ProjectHash =>
  ProjectHash.make(`p-${createHmac("sha256", Buffer.from(salt, "hex")).update(path, "utf8").digest("hex").slice(0, 12)}`)

// ---------------------------------------------------------------- the digest

export { programNames }

/** What is printed in place of a value that is not in its list. */
export const other = "other"

const closed = <const L extends string>(list: ReadonlyArray<L>) => Schema.Literals([...list, other])

/** The value, or `other` when the list does not have it. */
export const inList = <L extends string>(list: { readonly literals: ReadonlyArray<L | typeof other> }, value: string): L | typeof other =>
  list.literals.find((one) => one === value) ?? other

/** A percentile of nothing is `null`: the checks that are running have no duration. */
const Duration = Schema.NullOr(Amount)

/** The lists that are data and not code: the models that have a price and the guide ids in `guides.yaml`. */
export interface DigestLists {
  readonly models: ReadonlyArray<string>
  readonly rows: ReadonlyArray<string>
}

/** One line of one project for each day, version and kind of figure. A column never holds a free text, so nothing has to be cleaned. */
export const digestLines = ({ models, rows }: DigestLists) => {
  const every = {
    project: ProjectHash,
    day: Day,
    /** `null` in what comes from a table that does not keep it. */
    version: Schema.NullOr(Version)
  }
  return {
    calls: Schema.Struct({
      kind: Schema.Literal("calls"),
      ...every,
      program: closed(programNames),
      exit_code: ExitCode,
      count: Count,
      seconds_p50: Amount,
      seconds_p95: Amount,
      seconds_max: Amount,
      /** Only in the first one, when it was asked from a day of which not everything is kept. */
      complete_since: Schema.optionalKey(Day)
    }),
    failures: Schema.Struct({ kind: Schema.Literal("failures"), ...every, fingerprint: Fingerprint, program: closed(programNames), class: FailureClass, count: Count }),
    checks: Schema.Struct({ kind: Schema.Literal("checks"), ...every, suite: Suite, state: CheckState, count: Count, seconds_p50: Duration, seconds_p95: Duration }),
    check_weeks: Schema.Struct({ kind: Schema.Literal("check_weeks"), ...every, full_p90: Duration, quick_p90: Duration }),
    reviews: Schema.Struct({ kind: Schema.Literal("reviews"), ...every, round: Positive, state: ReviewState, scope: ReviewScope, count: Count }),
    changes: Schema.Struct({
      kind: Schema.Literal("changes"),
      ...every,
      change_kind: ChangeKind,
      outcome: Schema.Literals(["merged", "abandoned"]),
      count: Count,
      rounds_p50: Duration,
      minutes_p50: Duration,
      minutes_p95: Duration
    }),
    tokens: Schema.Struct({
      kind: Schema.Literal("tokens"),
      ...every,
      role: TeamRole,
      model: closed(models),
      turns: Count,
      tokens_in: Count,
      tokens_cached: Count,
      tokens_written: Count,
      tokens_out: Count,
      searches: Count
    }),
    /** By the role that did each part. `tokens_in` is all that was not in the cache, also what was written in it. */
    architectures: Schema.Struct({
      kind: Schema.Literal("architectures"),
      ...every,
      architecture_kind: ArchitectureKind,
      level: Architecture.fields.level,
      role: TeamRole,
      count: Count,
      sessions: Count,
      tokens_in: Count,
      tokens_cached: Count,
      tokens_out: Count
    }),
    times: Schema.Struct({ kind: Schema.Literal("times"), ...every, role: TeamRole, llm_ms: Count, tool_ms: Count, ttft_ms: Count, ttft_steps: Count }),
    waits: Schema.Struct({ kind: Schema.Literal("waits"), ...every, role: TeamRole, waits_for: WaitsFor, count: Count, minutes: Amount }),
    duties: Schema.Struct({ kind: Schema.Literal("duties"), ...every, duty: DutyKind, passed_up: Count, given_again: Count }),
    capabilities: Schema.Struct({ kind: Schema.Literal("capabilities"), ...every, row: closed(rows), opened: Count }),
    prompts: Schema.Struct({ kind: Schema.Literal("prompts"), ...every, role: TeamRole, prompt_sha256: Schema.NullOr(Sha256), first_reviews: Count, first_reviews_passed: Count })
  } as const
}
export type DigestLines = ReturnType<typeof digestLines>
export type DigestKind = keyof DigestLines
export type DigestLine = { [K in DigestKind]: DigestLines[K]["Type"] }[DigestKind]

export const DigestLine = (lists: DigestLists): Schema.Codec<DigestLine, unknown> => Schema.Union(Object.values(digestLines(lists)))

/** The only texts of a line that are not of a closed list: a hash, a fingerprint, a day and a version. None has room for prose. */
export const digestTexts = [ProjectHash, Sha256, Fingerprint, Day, Version] as const
