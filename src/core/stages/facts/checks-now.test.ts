import { describe, expect, it } from "vitest"
import { checksNow } from "./checks-now.ts"

type State = "running" | "passed" | "failed" | "interrupted"
const now = (...states: ReadonlyArray<State>) => checksNow(states.map((state) => ({ state })))

describe("how the checks of one tree stand", () => {
  it("fails only after the second time in a row", () => {
    expect(now()).toBe("none")
    expect(now("running")).toBe("running")
    expect(now("failed")).toBe("none")
    expect(now("failed", "running")).toBe("running")
    expect(now("failed", "failed")).toBe("failed")
    expect(now("failed", "passed")).toBe("passed")
    expect(now("passed")).toBe("passed")
  })

  it("keeps a pass while it is asked again, and until it fails twice", () => {
    expect(now("passed", "running")).toBe("passed")
    expect(now("passed", "failed")).toBe("passed")
    expect(now("passed", "failed", "failed")).toBe("failed")
  })

  it("one that was cut says nothing", () => {
    expect(now("interrupted")).toBe("none")
    expect(now("failed", "interrupted")).toBe("none")
    expect(now("failed", "interrupted", "failed")).toBe("failed")
    expect(now("passed", "interrupted")).toBe("passed")
  })
})
