import { describe, expect, it } from "vitest"
import { compactAt, compactBetweenTurnsAt, stretchOf } from "./compaction.ts"

describe("the length of a conversation", () => {
  const with_ = (read: number | null, write: number | null) => {
    const stretch = stretchOf({ read, write })
    return [compactAt(120_000, stretch), compactAt(150_000, stretch), compactBetweenTurnsAt(stretch)]
  }

  it("is the one of the roles with the prices that it was calculated for, and when nobody knows them", () => {
    expect(with_(0.05, 1)).toEqual([120_000, 150_000, 80_000])
    expect(with_(null, null)).toEqual([120_000, 150_000, 80_000])
  })
  it("is longer when writing costs more or reading less, and shorter when reading costs more", () => {
    expect(with_(0.05, 1.25)).toEqual([130_000, 160_000, 90_000])
    expect(with_(0.03, 1)).toEqual([150_000, 190_000, 100_000])
    expect(with_(0.1, 1)).toEqual([100_000, 110_000, 60_000])
  })
  it("is never under what a summary saves", () => {
    expect(with_(1, 1)).toEqual([100_000, 100_000, 40_000])
  })
})
