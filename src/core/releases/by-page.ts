import type { Decision } from "../schema/records/decision.ts"
import type { RecordOf } from "../schema/records/record.ts"

/** A release approved at the provider ends its decision with that page. What is before may have an address of the code that goes out. */
export const isByPage = (decision: RecordOf<Decision> | undefined): boolean =>
  decision?.sections.some(({ text }) => {
    const last = text.trimEnd().split("\n").at(-1)!
    return !last.startsWith("- ") && last.includes("https://")
  }) === true
