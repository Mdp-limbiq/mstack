import { describe, expect, it } from "vitest"
import { Address } from "../../schema/address.ts"
import { ChangeName, Commit, Slug } from "../../schema/ids.ts"
import type { Finding } from "../../schema/records/review.ts"
import type { NewMessageOf } from "../../services/store.ts"
import { fit, isTooLong } from "./fit.ts"

const all = "the file texts/abc"
const change = ChangeName.make("late")
const common = { from: Address.make("reviewer/late"), subject: "late", change } as const
const finding = (at: number, text: string): Finding => ({ id: Slug.make(`f${at}`), text })
const failed = (findings: ReadonlyArray<Finding>): NewMessageOf<"review.failed"> => {
  const [first, ...rest] = findings
  return { ...common, kind: "review.failed", to: Address.make("writer/late"), body: { findings: [first!, ...rest], checks: null } }
}
const many = (count: number, text = "a text of about a hundred and five letters, ".repeat(3)) => Array.from({ length: count }, (_, at) => finding(at, text))

describe("a message that the board would refuse", () => {
  it("is left as it is when it is not too long", () => {
    const message = failed(many(3))
    expect(fit(message, { all })).toBe(message)
  })

  it("with many findings, has the first ones whole, how many are missing and where they are", () => {
    const { body: { findings } } = fit(failed(many(60)), { all })
    const last = findings.at(-1)!
    expect(isTooLong(fit(failed(many(60)), { all }))).toBe(false)
    expect(findings[0]).toEqual(many(1)[0])
    expect(findings.length).toBeGreaterThan(20)
    expect(last.text).toContain(all)
    expect(last.text).toContain(`${60 - (findings.length - 1)} more`)
  })

  it("with long texts and few findings, keeps each one and says where they are whole", () => {
    const { body: { findings } } = fit(failed(many(5, "x".repeat(4000))), { all })
    expect(findings.map(({ id }) => id)).toEqual(["f0", "f1", "f2", "f3", "f4", "the-rest"])
    expect(findings[0]!.text.length).toBeGreaterThan(200)
  })

  it.each([
    ["500 findings", failed(many(500))],
    ["an id of 9,000 letters", failed([{ ...finding(1, "x"), id: Slug.make("f".repeat(9000)) }])]
  ])("fits whatever it has: %s", (_, message) => expect(isTooLong(fit(message, { all }))).toBe(false))

  it("of a conflict names some files and says how many more there are", () => {
    const [first, ...rest] = Array.from({ length: 250 }, (_, at) => `src/generated/snapshots/part-${at}.snap.txt`)
    const { body: { files } } = fit({ ...common, from: "supervisor", kind: "merge.conflict", to: Address.make("writer/late"), body: { files: [first!, ...rest], meets: null } }, { all: "git names them" })
    expect(files[0]).toBe(first)
    expect(files.at(-1)).toBe(`… and ${250 - (files.length - 1)} more: git names them`)
  })

  it("for a CTO says which overlaps it left out", () => {
    const overlaps = Array.from({ length: 90 }, (_, at) => ({ change: ChangeName.make(`other-${at}`), files: [`src/a-${at}-${"x".repeat(120)}.ts`] }))
    const { body } = fit({ ...common, from: "supervisor", kind: "change.merged", to: Address.make("general-cto"), body: { commit: Commit.make("a".repeat(40)), ready: [], overlaps } }, { all })
    expect(body.overlaps.at(-1)!.files[0]).toContain("more changes")
  })
})
