import { Time } from "../schema/ids.ts"
import type { AccountId } from "../schema/ids.ts"
import type { AccountStateRow } from "../schema/tables/index.ts"
import type { TurnEnd } from "../services/accounts.ts"

// How many sessions of an account may be busy, and whether it is spent.

/** Of one that nobody used yet: one session at a time until it answers well. */
export const newState = (account: AccountId): AccountStateRow => ({
  account,
  state: "unknown",
  places: 1,
  resets_at: null,
  next_try_at: null,
  seen_at: null,
  ask_at: null
})

const after = (at: Time, minutes: number) => Time.make(new Date(Date.parse(at) + minutes * 60_000).toISOString())

/** It answered: whatever closed it is over. */
export const openState = (row: AccountStateRow, at: Time): AccountStateRow => ({
  ...row,
  state: "open",
  resets_at: null,
  next_try_at: null,
  seen_at: at
})

/** `busy`: how many of its sessions call their model now, in the whole computer. */
export const afterTurn = (row: AccountStateRow, end: TurnEnd, at: Time, askAgainMinutes: number, busy: number): AccountStateRow => {
  switch (end._tag) {
    case "Good":
      return { ...openState(row, at), places: row.places + 1 }
    case "SlowDown":
      // It answered, so it is not spent. The places grow with each good turn, so what was too much is what is at work now
      return { ...row, places: Math.max(1, Math.floor(Math.min(row.places, busy) / 2)), seen_at: at }
    case "Spent":
      return {
        ...row,
        state: "spent",
        resets_at: end.resets_at,
        next_try_at: end.resets_at ?? after(at, askAgainMinutes),
        seen_at: at
      }
  }
}
