import { expect, test } from "vitest"
import { partOf } from "./of-portfolio.ts"

test("each entry of the prompt of a project is one line, also one with many spaces or written in several", () => {
  const now = `- One${" ".repeat(200_000)}more\n- Two\n\n  goes on  \n here\n- Three`
  expect(partOf(`The rest\n**Since your last turn**\n- Before\n**Now**\n${now}`)).toEqual({ since: ["Before"], now: [`One${" ".repeat(200_000)}more`, "Two goes on here", "Three"] })
})
