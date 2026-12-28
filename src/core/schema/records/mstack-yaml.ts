import { Option, Predicate, Schema, SchemaGetter } from "effect"
import { Format, Positive, Text, TimeZone } from "../ids.ts"
import { when } from "../rule.ts"
import type { Rule } from "../rule.ts"
import { findSecrets } from "../secrets.ts"
import { Overrides, overridable } from "../settings.ts"
import { Cron } from "./documents.ts"
import { retiredField } from "./record.ts"

// `mstack.yaml`, in the branch of the product. It is not a record: it has no `rev`, because git keeps its versions.

export const ProductKind = Schema.Literals(["web", "ios", "desktop", "api", "command"])
export type ProductKind = typeof ProductKind.Type

/** How a product that stays running is started. */
const Serve = Schema.Struct({
  command: Text,
  /** What says that it answers: a path, asked by HTTP, or a command that exits 0. */
  ready: Schema.Union([
    Schema.Struct({ path: Schema.String.pipe(Schema.check(Schema.isPattern(/^\/\S*$/, { expected: "a path that starts with /" }))) }),
    Schema.Struct({ command: Text })
  ]),
  timeout_seconds: Schema.optionalKey(Positive)
})
/** Of `serve`, when the file does not say another one. */
export const serveTimeoutSeconds = 60
/** Of `checks.target_minutes`, the same. */
export const targetMinutes = 5

const Paths = Schema.Array(Text)

/** `init` leaves it as `null` for who knows it, and until then it is as if it were not there. */
const ToFill = Schema.optionalKey(Schema.NullOr(Text)).pipe(Schema.decodeTo(Schema.optionalKey(Text), {
  decode: SchemaGetter.transformOptional(Option.filter((command: string | null) => command !== null)),
  encode: SchemaGetter.passthrough()
}))

const product = Schema.Struct({
  settings: Schema.optionalKey(Overrides),
  format: Format,
  base: Text,
  prepare: Schema.optionalKey(Text),
  prepare_inputs: Schema.optionalKey(Paths),
  checks: Schema.Struct({
    quick: ToFill,
    full: Text,
    /** What nine of every ten full runs should take at most. */
    target_minutes: Schema.optionalKey(Positive),
    timeout_minutes: Positive,
    slots: retiredField
  }),
  judges: Schema.optionalKey(Paths),
  start: Schema.optionalKey(Text),
  serve: Schema.optionalKey(Serve),
  product: Schema.Array(ProductKind),
  danger: Schema.optionalKey(Paths),
  /** The files of the pipeline and the code of the infrastructure. They count as `danger` everywhere: `dangerOf`. */
  danger_infrastructure: Schema.optionalKey(Paths),
  documents: Schema.optionalKey(Paths),
  ignore_paths: Schema.optionalKey(Paths),
  merge: Schema.Struct({
    with: Schema.optionalKey(Schema.Literal("queue").annotate({ message: "merge.with: command no longer exists. Remove merge.with and merge.command" })),
    command: Schema.optionalKey(Schema.Null),
    /** The name of a remote, or `none`. */
    push: Text
  }).pipe(Schema.decodeTo(Schema.Struct({ push: Text }), {
    decode: SchemaGetter.transform(({ push }) => ({ push })),
    encode: SchemaGetter.passthrough()
  })),
  /** When what comes from production is read, while the project has no target that says it. */
  infrastructure_read_at: Schema.optionalKey(Schema.Struct({ cron: Cron, time_zone: TimeZone }))
})
export const MstackYaml = product
export type MstackYaml = typeof MstackYaml.Type

/** The paths where an error costs money, access or data, with the ones from where a credential could be reached. */
export const dangerOf = ({ danger = [], danger_infrastructure = [] }: Pick<MstackYaml, "danger" | "danger_infrastructure">): ReadonlyArray<string> =>
  [...danger, ...danger_infrastructure]

export const mstackYamlRules: ReadonlyArray<Rule<MstackYaml>> = [
  {
    id: "prepare-inputs",
    satisfy: "Name in `prepare_inputs` the files that the result of `prepare` depends on",
    broken: (file) => when(file.prepare !== undefined && (file.prepare_inputs ?? []).length === 0, "`prepare` has no `prepare_inputs`")
  }
]

/** Only under `settings` is an unknown key passed over. Setup names the first one on each path, never the data under it. */
export const unknownKeys = (raw: unknown): ReadonlyArray<string> => {
  const names = (value: unknown, fields: object, prefix = "") => !Predicate.isObject(value) ? [] :
    Object.keys(value).filter((name) => !Object.hasOwn(fields, name) && findSecrets(name).length === 0).map((name) => prefix + name)
  if (!Predicate.isObject(raw) || !Predicate.isObject(raw.settings)) return []
  const keys = names(raw.settings, overridable, "settings.")
  for (const [group, fields] of Object.entries(overridable)) keys.push(...names(raw.settings[group], fields, `settings.${group}.`))
  return keys
}
