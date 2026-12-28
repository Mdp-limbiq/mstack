import { Schema } from "effect"

// Ids and words that every other schema is made of.

const word = (pattern: RegExp, expected: string) =>
  Schema.String.pipe(Schema.check(Schema.isPattern(pattern, { expected })))

const slug = /^[a-z0-9]+(-[a-z0-9]+)*$/
const slugExpected = "lower case letters, digits and single hyphens"

/** The version of every file and header. A text, so that it is never the number 2. */
export const Format = Schema.Literal("2.0")

/** Prose with something in it: a field of only spaces is an empty field. */
export const Text = Schema.String.pipe(Schema.check(Schema.isPattern(/\S/, { expected: "a text that is not empty" })))

/** A change, item, decision, request, flag or line: one word that names it. */
export const Subject = word(/^\S{1,256}$/, "one name with no space")

/** What the old system did not say. Accepted only with `origin: v1`. */
export const NotRecorded = Schema.Literal("not recorded")
export const orNotRecorded = <S extends Schema.Constraint>(schema: S) => Schema.Union([schema, NotRecorded])

// ---------------------------------------------------------------- words

export const teamRoles = [
  "general-cto",
  "line-cto",
  "writer",
  "reviewer",
  "researcher",
  "architect",
  "documenter",
  "operator",
  "product",
  "infrastructure-cto"
] as const
/** The roles that are sessions of dsh. */
export const TeamRole = Schema.Literals(teamRoles)
export type TeamRole = typeof TeamRole.Type

export const roles = ["controller", ...teamRoles] as const
export const Role = Schema.Literals(roles)
export type Role = typeof Role.Type

export const changeKinds = ["feature", "fix", "reshape", "speed", "question", "document"] as const
export const ChangeKind = Schema.Literals(changeKinds)
export type ChangeKind = typeof ChangeKind.Type

export const Level = Schema.Literals(["experiment", "pilot", "product"])
export type Level = typeof Level.Type

export const Effort = Schema.Literals(["minimal", "low", "medium", "high", "xhigh", "max"])
export type Effort = typeof Effort.Type

export const Suite = Schema.Literals(["quick", "full"])
export type Suite = typeof Suite.Type

// ---------------------------------------------------------------- names

export const Slug = word(slug, slugExpected).pipe(Schema.brand("Slug"))
export type Slug = typeof Slug.Type

export const Line = word(slug, slugExpected).pipe(Schema.brand("Line"))
export type Line = typeof Line.Type

export const ChangeName = word(slug, slugExpected).pipe(Schema.brand("ChangeName"))
export type ChangeName = typeof ChangeName.Type

export const ItemId = word(/^[A-Z][A-Z0-9]*(-[A-Z0-9]+)+$/, "an item id, such as WEB-014").pipe(Schema.brand("ItemId"))
export type ItemId = typeof ItemId.Type

export const MilestoneId = word(slug, slugExpected).pipe(Schema.brand("MilestoneId"))
export type MilestoneId = typeof MilestoneId.Type

/** `<date>-<slug>`: requests, decisions, notices, architectures, research, asks of the product role. It is the whole name of the file. */
export const DatedId = word(/^\d{4}-\d{2}-\d{2}-[a-z0-9]+(-[a-z0-9]+)*$/, "a date and a name, such as 2026-12-23-invoice-dates").pipe(Schema.brand("DatedId"))
export type DatedId = typeof DatedId.Type

/** A round of the talk about the product, counted from 1 in the whole project. It is the whole name of the file. */
export const RoundId = word(/^[1-9]\d*$/, "the number of a round, such as 3").pipe(Schema.brand("RoundId"))
export type RoundId = typeof RoundId.Type

/** The name of a project in `projects.yaml`, and what `--project` takes. */
export const ProjectName = word(slug, slugExpected).pipe(Schema.brand("ProjectName"))
export type ProjectName = typeof ProjectName.Type

export const ProviderId = word(slug, slugExpected).pipe(Schema.brand("ProviderId"))
export type ProviderId = typeof ProviderId.Type

export const AccountId = word(slug, slugExpected).pipe(Schema.brand("AccountId"))
export type AccountId = typeof AccountId.Type

export const PoolId = word(slug, slugExpected).pipe(Schema.brand("PoolId"))
export type PoolId = typeof PoolId.Type

export const BatchId = word(/^b-\d{4,}$/, "a batch id, such as b-0192").pipe(Schema.brand("BatchId"))
export type BatchId = typeof BatchId.Type

export const Uuid = word(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "a UUID in lower case").pipe(Schema.brand("Uuid"))
export type Uuid = typeof Uuid.Type

/** Programs write full commit ids. Existing records may use short ones. */
export const Commit = word(/^[0-9a-f]{7,64}$/, "a commit: 7 to 64 hexadecimal digits, in quotes if they are all digits").pipe(Schema.brand("Commit"))
export type Commit = typeof Commit.Type

export const Sha256 = word(/^[0-9a-f]{64}$/, "a sha256 in hexadecimal").pipe(Schema.brand("Sha256"))
export type Sha256 = typeof Sha256.Type

/** What a check result belongs to. */
export const TreeKey = word(/^[0-9a-f]{64}$/, "a sha256 in hexadecimal").pipe(Schema.brand("TreeKey"))
export type TreeKey = typeof TreeKey.Type

// ---------------------------------------------------------------- time

const realDay = (text: string) => {
  const day = text.slice(0, 10)
  const at = new Date(`${day}T00:00:00Z`)
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(day)
}

/**
 * ISO 8601 in UTC, kept as text. mstack always writes it with three decimals, as `toISOString` does: texts sort by time only
 * when all have the same ones. Records written by the owner may have fewer.
 */
export const Time = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?Z$/, { expected: "a time in UTC, such as 2026-12-23T10:04:00Z" }),
    Schema.makeFilter(realDay, { expected: "a day that exists" })
  ),
  Schema.brand("Time")
)
export type Time = typeof Time.Type

export const Day = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/, { expected: "a day, such as 2027-01-31" }),
    Schema.makeFilter(realDay, { expected: "a day that exists" })
  ),
  Schema.brand("Day")
)
export type Day = typeof Day.Type

export const Hour = word(/^([01]\d|2[0-3]):[0-5]\d$/, "an hour, such as 22:00").pipe(Schema.brand("Hour"))
export type Hour = typeof Hour.Type

const knownZone = (zone: string) => {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).format(0) !== ""
  } catch {
    return false
  }
}
export const TimeZone = Schema.String.pipe(
  Schema.check(Schema.makeFilter(knownZone, { expected: "a time zone, such as America/Argentina/Buenos_Aires" })),
  Schema.brand("TimeZone")
)
export type TimeZone = typeof TimeZone.Type

// ---------------------------------------------------------------- numbers

export const Count = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)))
export const Positive = Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)))
export const Amount = Schema.Finite.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)))
export const Port = Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 65535 })))
/** The first of ten ports in a row, `MSTACK_PORT_BASE`. A multiple of ten, so that two groups never share a part. */
export const PortBase = Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1030, maximum: 65520 }), Schema.isMultipleOf(10)))
/** Of a reading: a provider may say more than 100. */
export const Percent = Amount
