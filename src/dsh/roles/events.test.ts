import { assert, it } from "@effect/vitest"
import type { SessionEvent } from "@deepseek-ai/dsh-session"
import { Uuid } from "../../core/schema/ids.ts"
import { keepUsed, newSeen, readEvent, takeUsed } from "./events.ts"

const session = Uuid.make("00000000-0000-4000-8000-000000000001")
const event = (type: string, data: object) => ({ type, data }) as unknown as SessionEvent

const tokens = (one: number, cached = 0, written = 0, out = 0) => ({ in: one, cached, written, out })

it("the tokens of a turn are the ones of all its requests, and what was used besides is told when it ends", () => {
  const seen = newSeen()
  const read = (one: SessionEvent) => readEvent(session, seen, one, () => undefined)
  read(event("turn/start", { turn: 1 }))
  assert.isUndefined(keepUsed(session, seen, "turn", { tokens: tokens(10, 0, 100, 5), searches: 0 }))
  read(event("tool/call", {}))
  assert.strictEqual(seen.toolsRunning, 1)
  read(event("tool/result", {}))
  for (const searches of [1, 2]) keepUsed(session, seen, "search", { tokens: tokens(3), searches })
  keepUsed(session, seen, "scout", { tokens: tokens(7, 1), searches: 0 })
  keepUsed(session, seen, "turn", { tokens: tokens(20, 110, 0, 7), searches: 0 })
  assert.deepInclude(read(event("turn/end", { turn: 1, reason: { kind: "completed" } })), { tokens: tokens(30, 110, 100, 12), end: { _tag: "Ended" } })
  assert.deepStrictEqual(takeUsed(session, seen), [
    { session, _tag: "Used", purpose: "search", tokens: tokens(6), searches: 3 },
    { session, _tag: "Used", purpose: "scout", tokens: tokens(7, 1), searches: 0 }
  ])
  assert.strictEqual(seen.toolsRunning, 0)
})

it("what is used with no turn is told at once, and a turn that its session leaves in the middle is told when it closes", () => {
  const seen = newSeen()
  const scout = { tokens: tokens(7), searches: 0 }
  for (const its of [seen, undefined]) assert.deepStrictEqual(keepUsed(session, its, "scout", scout), { session, _tag: "Used", purpose: "scout", ...scout })
  readEvent(session, seen, event("turn/start", { turn: 2 }), () => undefined)
  keepUsed(session, seen, "turn", scout)
  assert.deepStrictEqual(takeUsed(session, seen), [{ session, _tag: "Used", purpose: "turn", ...scout }])
  assert.deepStrictEqual(takeUsed(session, seen), [])
})

it("a turn that failed is of the account only when its provider said that it ended", () => {
  const ends = (error: object, spent?: { code: string | null; resets_at: null }) => {
    const said = readEvent(session, newSeen(), event("turn/end", { turn: 1, reason: { kind: "error", error } }), () => spent)
    return said?._tag === "TurnEnded" ? said.end : undefined
  }
  const own = { code: "it_is_over", resets_at: null }
  assert.deepStrictEqual(ends({ code: "RATE_LIMIT", message: "no more" }, own), { _tag: "Quota", ...own })
  assert.deepStrictEqual(ends({ code: "TRANSPORT", message: "cut" }), { _tag: "Failed", why: "TRANSPORT: cut" })
})
