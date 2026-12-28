import { describe, expect, test } from "vitest"
import { bare, sentencesOf } from "./sentences.ts"

describe("the sentences of a text", () => {
  test("are cut at a full stop, a question and a blank line, and not at another mark or at the end of a line", () => {
    expect(sentencesOf("One. Two! Three? Four: five; six\nseven\n\nEight")).toEqual(["One.", "Two!", "Three?", "Four: five; six seven", "Eight"])
    expect(sentencesOf("Wait... then go. «Go.» Now")).toEqual(["Wait... then go.", "«Go.»", "Now"])
    expect(sentencesOf("Keep a store, e.g. Postgres. Now")).toEqual(["Keep a store, e.g. Postgres.", "Now"])
    expect(sentencesOf(" \n\n")).toEqual([])
  })

  test("go on after a colon, and the item of a list keeps its mark", () => {
    expect(sentencesOf("Not true:\n\nIt ends.")).toEqual(["Not true: It ends."])
    expect(sentencesOf("1. One. It ends.\n2) It goes on\nhere\n* **It** waits\n\nIt is over")).toEqual(["- One. It ends.", "- It goes on here", "- It waits", "It is over"])
  })

  test("are compared with no quotes and no full stop", () => {
    for (const one of ["It ends", "It ends.", "«It ends»", "«It ends.»", "“It ends”.", "\"It ends.\""]) expect(bare(one)).toBe("It ends")
    for (const one of ["It ends?", "It ends.»", "«It ends", "(It ends)"]) expect(bare(one)).not.toBe("It ends")
  })

  test("come out at once from a text of blank lines and spaces", () => {
    const many = 200_000
    expect(sentencesOf(`One${" \n".repeat(many)}Two${" ".repeat(many)}three${".".repeat(many)} ${"«".repeat(many)}`)).toHaveLength(2)
  })
})
