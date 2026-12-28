import type { SessionEvent as DshEvent, TurnEndReason } from "@deepseek-ai/dsh-session"
import { QUOTA_EXCEEDED_CODE } from "@deepseek-ai/dsh-llm"
import type {} from "@deepseek-ai/dsh-llm-retry"
import type { EndOfTurn, SessionEvent, TokensUsed } from "../../core/services/host.ts"
import type { UsePurpose } from "../../core/schema/tables/index.ts"
import type { Uuid } from "../../core/schema/ids.ts"
import type { SpentNow } from "../accounts/credentials.ts"

// What dsh tells of a session, in the words of mstack.

const none: TokensUsed = { in: 0, cached: 0, written: 0, out: 0 }
const added = (one: TokensUsed, other: TokensUsed): TokensUsed =>
  ({ in: one.in + other.in, cached: one.cached + other.cached, written: one.written + other.written, out: one.out + other.out })

export interface Used {
  readonly tokens: TokensUsed
  readonly searches: number
}

/** What is known of an open session only because its events were seen. */
export interface Seen {
  /** What it used in the turn that it is in. Undefined between turns. */
  used: Map<UsePurpose, Used> | undefined
  toolsRunning: number
  lastEventAt: number
}
export const newSeen = (): Seen => ({ used: undefined, toolsRunning: 0, lastEventAt: Date.now() })

const endOf = (reason: TurnEndReason, spent: SpentNow | undefined): EndOfTurn => {
  switch (reason.kind) {
    case "completed":
    case "max-tokens":
      return { _tag: "Ended" }
    case "aborted":
    case "interrupted":
      return { _tag: "Cancelled" }
    case "error":
      // dsh has one code for all the providers. The one of the provider was seen when its request failed
      if (spent !== undefined) return { _tag: "Quota", ...spent }
      if (reason.error.code === QUOTA_EXCEEDED_CODE) return { _tag: "Quota", code: null, resets_at: null }
      return { _tag: "Failed", why: `${reason.error.code}: ${reason.error.message}` }
    default:
      return { _tag: "Failed", why: `the turn ended as \`${reason.kind}\`` }
  }
}

/** One request ended. In a turn it is kept until the turn ends, so that the store is not written at each request. */
export const keepUsed = (session: Uuid, seen: Seen | undefined, purpose: UsePurpose, now: Used): SessionEvent | undefined => {
  if (seen?.used === undefined) return { session, _tag: "Used", purpose, ...now }
  const before = seen.used.get(purpose)
  seen.used.set(purpose, before === undefined ? now : { tokens: added(before.tokens, now.tokens), searches: before.searches + now.searches })
  return undefined
}

/** What was kept, when the turn is over or its session is closed in the middle of it. */
export const takeUsed = (session: Uuid, seen: Seen): ReadonlyArray<SessionEvent> => {
  const all = [...(seen.used ?? [])]
  seen.used = undefined
  return all.map(([purpose, now]) => ({ session, _tag: "Used", purpose, ...now }))
}

/** Keeps what the event says in `seen`, and gives the one of mstack when it is one. `spent`: how its account ended, if it did. */
export const readEvent = (session: Uuid, seen: Seen, event: DshEvent, spent: () => SpentNow | undefined): SessionEvent | undefined => {
  seen.lastEventAt = Date.now()
  switch (event.type) {
    case "turn/start":
      seen.used ??= new Map()
      seen.toolsRunning = 0
      return { session, _tag: "TurnStarted", turn: event.data.turn }
    case "tool/call":
      seen.toolsRunning += 1
      return undefined
    case "tool/result":
      seen.toolsRunning = Math.max(0, seen.toolsRunning - 1)
      return undefined
    case "turn/end": {
      const tokens = seen.used?.get("turn")?.tokens ?? none
      seen.used?.delete("turn")
      return { session, _tag: "TurnEnded", turn: event.data.turn, end: endOf(event.data.reason, spent()), tokens }
    }
    case "llm/retry":
      return event.data.failure.code === "RATE_LIMIT" ? { session, _tag: "SlowDown" } : undefined
    case "compaction/end":
      return event.data.error === undefined ? { session, _tag: "Compacted" } : undefined
    default:
      return undefined
  }
}

