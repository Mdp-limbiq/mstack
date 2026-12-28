import { Schema } from "effect"
import { teamRoles } from "../../schema/ids.ts"
import { recordKinds } from "../../schema/records/index.ts"
import type { RecordKindName } from "../../schema/records/index.ts"
import { anyShell, ctos, everybody } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input, option } from "../fields.ts"
import { Text } from "./shared.ts"

const names = Object.keys(recordKinds) as ReadonlyArray<RecordKindName>
/** What can be read. The decision log is only added to, with `record log`, and what came from production with `infrastructure read`. */
const readable = [...names, "decision-log", "measure", "bill", "provider-notice"] as const

/** What `init` and `record put` refuse in a text, whatever the kind is. */
export const formRefusals = ["yaml", "record-header", "record-schema", "record-headings", "record-headings-in-text", "record-form", "record-not-recorded"]

/** The kinds that a program of their own writes, because it does more than to write them. `put` takes none of these. */
export const writtenByPrograms = ["change", "request", "decision", "notice", "pending", "architecture", "architecture-target", "architecture-stage", "research", "release", "product", "product-ask", "product-round"] as const satisfies ReadonlyArray<RecordKindName>

const ruleIds = [
  ...new Set(names.filter((name) => !writtenByPrograms.some((one) => one === name)).flatMap((name) => recordKinds[name].rules.map(({ id }) => id)))
]

const kind = argument.required(Schema.Literals(names), names.join(", "))
const readKind = argument.required(Schema.Literals(readable), readable.join(", "))
const id = argument.optional(Text, "Its id. A note may use folders, such as research/prices. Without one for project, milestones, rules, system, costs, credentials, infrastructure-state and product")

export const record = contract({
  name: "record",
  runsOn: "project",
  forms: {
    get: form({
      does: "Prints one record",
      input: { kind: readKind, id },
      output: Schema.Struct({ kind: Text, id: Text, rev: Schema.Int, text: Text }),
      who: everybody,
      refusals: ["no-such-record"]
    }),
    list: form({
      does: "Lists the records of one kind",
      input: { kind: readKind },
      /** The header of each one, with its title. */
      output: Schema.Struct({ id: Text, title: Text, header: Schema.Record(Schema.String, Schema.Unknown) }),
      many: true,
      who: everybody
    }),
    put: form({
      does: "Writes one record, whole",
      input: {
        kind,
        id,
        rev: option.requiredNumber(
          Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
          "The `rev` that you read. 0 for a new one",
          { value: "<n>" }
        ),
        record: input.prose("The record as `record get` prints it: its header in YAML and its text")
      },
      output: Schema.Struct({ kind: Text, id: Text, rev: Schema.Int }),
      who: [...teamRoles, "supervisor"],
      writes: true,
      refusals: [
        "started-on",
        "other-rev",
        "not-your-record",
        "no-key",
        "secret",
        "tool-path",
        "infrastructure-line",
        "level-without-decision",
        "after-unknown",
        "after-circular",
        ...formRefusals,
        ...ruleIds
      ]
    }),
    log: form({
      does: "Adds a row to the decision log",
      input: {
        subject: input.key(Text, "What it is about: a change, an item, a request"),
        decision: input.key(Text, "What was decided"),
        why: input.key(Text, "Why"),
        evidence: input.optionalKey(Text, "What shows it")
      },
      output: Schema.Struct({ at: Text, subject: Text }),
      who: [...ctos, "supervisor"],
      writes: true,
      refusals: ["empty-field", "no-key"]
    }),
    check: form({
      does: "Checks all the records and the rules. Prints one line for each problem, and ends with 1 if there is one",
      input: {},
      output: Schema.Struct({ record: Text, rule: Text, says: Text, satisfy: Text }),
      many: true,
      who: anyShell
    })
  }
})
