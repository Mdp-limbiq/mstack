import { assert, describe, it } from "@effect/vitest"
import { Result } from "effect"
import { architecture } from "../program/contracts/architecture.ts"
import { now } from "../program/fields.ts"
import { editHeader } from "../schema/codec.ts"
import { Day } from "../schema/ids.ts"
import { architectureKinds } from "../schema/records/architecture.ts"
import { acceptRecord, recordKinds } from "../schema/records/index.ts"
import { emptyForms, filledIn } from "./fixtures/empty-forms.ts"

// The guide `architecture` against the records that it teaches to write. A key or a heading that is not there any more would
// send the architect to a refusal.

/** What a program writes of each one, and the architect never gives. The `rev` of a target is the one that was read. */
const ofPrograms = {
  point: { rev: 1, from: "2026-12-23-tax", decided: null },
  target: { from: "2026-12-23-tax", stage: null },
  stage: { rev: 1, from: "2026-12-23-tax", state: "next" }
}

describe("its empty forms", () => {
  it("filled in, are records that are accepted", () => {
    const day = Day.make("2026-12-23")
    const whole = (name: keyof typeof emptyForms) => Result.getOrThrow(editHeader(filledIn(emptyForms[name]), { rev: 1, ...ofPrograms[name] }))
    const says = (read: Result.Result<unknown, unknown>) => (Result.isFailure(read) ? JSON.stringify(read.failure) : "accepted")
    assert.strictEqual(says(acceptRecord(recordKinds["architecture-point"], whole("point"), day)), "accepted")
    assert.strictEqual(says(acceptRecord(recordKinds["architecture-target"], whole("target"), day)), "accepted")
    assert.strictEqual(says(acceptRecord(recordKinds["architecture-stage"], whole("stage"), day)), "accepted")
  })

  it("go in the fields of `architecture_submit` that have their name", () => {
    const given = now(architecture.forms.submit.input).map(([key]) => key)
    for (const kind of architectureKinds.filter((one) => one !== "change")) {
      assert.include(given, kind)
    }
  })
})
