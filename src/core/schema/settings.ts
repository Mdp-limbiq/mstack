import { Predicate, Schema, SchemaGetter, Struct } from "effect"

/** A setting has the same limits in the package and in a project. */
const range = (min: number, max: number, integer = true) => {
  const expected = `${integer ? "an integer" : "a number"} from ${min} to ${max}`
  return Schema.Number.annotate({ message: `Expected ${expected}` }).check(Schema.makeFilter((value) =>
    (!integer || Number.isInteger(value)) && value >= min && value <= max, { expected }))
}

/** The wider ranges identify values that could already be in the base. */
const limits = (old: boolean) => Schema.Struct({
  duties: Schema.Struct({
    attempts: range(1, old ? 10 : 5),
    reminder_seconds: range(0, old ? 3600 : 900),
    poll_seconds: range(5, 120),
    retry_seconds: range(5, 60),
    max_retry_seconds: range(60, 3600),
    delivery_failures: range(1, 10),
    turn_failures: range(1, 10),
    restart_seconds: range(1, 60),
    restart_failures: range(2, 6),
    restart_window_minutes: range(5, 60),
    restart_pause_minutes: range(5, 60),
    resume_seconds: range(30, 300),
    resume_failures: range(2, 5),
    opening_failures: range(2, 5),
    lost_seconds: range(60, 300),
    silent_minutes: range(15, old ? 180 : 60),
    long_turn_minutes: range(60, 720)
  }),
  accounts: Schema.Struct({
    low_percent: range(0, 100)
  }),
  admission: Schema.Struct({
    cores_per_run: range(6, 64),
    start_seconds: range(old ? 150 : 180, 900),
    load_per_core: range(0.1, old ? 0.8 : 0.66, false),
    reserve_percent: range(25, 50),
    reserve_mib: range(4096, 16384),
    session_mib: range(10, 128),
    initial_mib: range(1024, 16384),
    samples: range(10, 50),
    history: range(100, 500),
    percentile: range(95, 100),
    promote_minutes: range(old ? 10 : 15, 60),
    wait_seconds: range(30, 60),
    renew_seconds: range(10, 25),
    lease_hours: range(24, 48)
  }),
  hours: Schema.Struct({
    environment_minutes: range(15, 60),
    night_minutes: range(5, 120),
    checks_minutes: range(5, 120),
    save_minutes: range(5, 30)
  }),
  kept: Schema.Struct({
    copies: range(old ? 1 : 3, 31),
    call_days: range(30, 365),
    retention_days: range(1, 3650),
    prepared_days: range(1, 365),
    orphan_hours: range(24, 720),
    event_page: range(50, 2000),
    evidence_characters: range(100, 6000),
    bus_messages: range(10000, 100000),
    service_log_lines: range(1, 20),
    log_lines: range(1, 200),
    log_characters: range(100, 6000),
    repair_tokens: range(10000, 200000),
    idle_minutes: range(1, 60)
  })
})
export const Settings = limits(false)
const previous = limits(true)
export type Settings = typeof Settings.Type

/** Ignore extras only on this mapping. Nested schemas such as checks and merge stay strict. */
export const knownFields = <F extends Schema.Struct.Fields>(shape: Schema.Struct<F>) =>
  Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.decodeTo(shape, {
    decode: SchemaGetter.transform((value) => Struct.pick(value, Object.keys(shape.fields)) as typeof shape.Encoded),
    encode: SchemaGetter.transform((value) => ({ ...value }))
  })) as Schema.Codec<typeof shape.Type, typeof shape.Encoded, typeof shape.DecodingServices, typeof shape.EncodingServices>

const { lease_hours, ...admission } = Settings.fields.admission.fields
export const overridable = {
  duties: Settings.fields.duties.fields,
  accounts: Settings.fields.accounts.fields,
  admission,
  hours: Settings.fields.hours.fields,
  kept: Settings.fields.kept.fields
}

const group = <F extends Schema.Struct.Fields>(fields: F) => Schema.optionalKey(knownFields(Schema.Struct(Struct.map(fields, Schema.optionalKey))))

export const Overrides = knownFields(Schema.Struct({
  duties: group(overridable.duties),
  accounts: group(overridable.accounts),
  admission: group(overridable.admission),
  hours: group(overridable.hours),
  kept: group(overridable.kept)
}))

/** Only a read of an existing base may replace a formerly valid override. Decode the whole file again afterwards. */
export const withoutLooseSettings = (file: unknown, ignored: Set<string>, defaults: Settings) => {
  if (!Predicate.isObject(file) || !Predicate.isObject(file.settings) || Array.isArray(file.settings)) return file
  const settings = { ...file.settings }
  for (const group of Struct.keys(overridable)) {
    const values = settings[group]
    if (!Predicate.isObject(values) || Array.isArray(values)) continue
    const before: Readonly<Record<string, Schema.Number>> = previous.fields[group].fields
    const packaged: Readonly<Record<string, number>> = defaults[group]
    const kept = { ...values }
    for (const [name, field] of Object.entries(overridable[group])) {
      if (Schema.is(before[name]!)(values[name]) && !Schema.is(field)(values[name])) {
        ignored.add(`${group}.${name}`)
        kept[name] = packaged[name]!
      }
    }
    settings[group] = kept
  }
  return { ...file, settings }
}
