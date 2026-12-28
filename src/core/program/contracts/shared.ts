import { Schema } from "effect"
import { Time, Uuid } from "../../schema/ids.ts"

// Shapes that the inputs and outputs of several programs share. What is a record or a row is in ../../schema.

/** `90s`, `10m`, `2h` or `1d`. */
export const Wait = Schema.String.pipe(Schema.check(Schema.isPattern(/^\d+(s|m|h|d)$/, { expected: "a time, such as 90s, 10m or 2h" })))

/** Where to go on in the list of events. */
export const Position = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)))

/** `<kind>/<id>@<first 16 of the text's sha256>`. */
export const Mark = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[a-z]+\/[^@\s]+@[0-9a-f]{16}$/, { expected: "a mark, as `mstack inbox` prints it" }))
)

/** How the work goes in one line, printed when the owner asks. */
export const Progress = Schema.String

/** A message or a report that was left for somebody. */
export const Sent = Schema.Struct({ id: Uuid, to: Schema.String })

export const Text = Schema.String
export const Texts = Schema.Array(Schema.String)
export const At = Time

export const ChatTool = Schema.Literals(["claude", "codex"])
