import { expect, it } from "@effect/vitest"
import { inside, joined, lengthOf, less, mostAtOnce } from "./spans.ts"

const span = (from: number, to: number) => ({ from, to })

it("joins what touches, in any order, and leaves out what has no length", () => {
  expect(joined([span(5, 8), span(0, 2), span(2, 3), span(6, 7), span(9, 9)])).toEqual([span(0, 3), span(5, 8)])
})

it("takes one out of another", () => {
  expect(less([span(0, 10)], [span(2, 3), span(5, 12)])).toEqual([span(0, 2), span(3, 5)])
  expect(less([span(0, 10)], [span(0, 10)])).toEqual([])
  expect(less([span(0, 1)], [span(1, 2)])).toEqual([span(0, 1)])
})

it("cuts to a day, and says how long", () => {
  expect(inside([span(0, 5), span(6, 7), span(9, 20)], span(4, 10))).toEqual([span(4, 5), span(6, 7), span(9, 10)])
  expect(lengthOf([span(4, 5), span(6, 9)])).toBe(4)
})

it("counts the most at once, and what follows another is not at once with it", () => {
  expect(mostAtOnce([span(0, 5), span(5, 9), span(1, 2)])).toBe(2)
  expect(mostAtOnce([])).toBe(0)
})
