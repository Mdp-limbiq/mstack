import { Clock, Effect } from "effect"
import type { Duration } from "effect"
import type { WakeRow } from "../core/schema/tables/index.ts"
import { MachineStore } from "../core/services/store.ts"
import { notTaken, timeAfter } from "./wakes.ts"

// The line that a chat was given and did not read yet. Each one is a turn, so a chat gets one until it takes what it was
// for: a turn may be long, and what wakes the chat comes after it.

const lineLease = (chat: string): string => `line/${chat}`
const nameOf = ({ at, event_seq, project }: WakeRow): string => `${project}/${event_seq}@${at}`

/** What the chat still has to be woken for, or undefined when there is nothing, or a line is on its way. */
export const needsLine = Effect.fnUntraced(function*(chat: string, projects: ReadonlyArray<string>) {
  const rows = yield* notTaken(chat, projects)
  const its = yield* (yield* MachineStore).row("lease", { name: lineLease(chat) })
  const isOnItsWay = its !== undefined && Date.parse(its.expires_at) > (yield* Clock.currentTimeMillis)
  return isOnItsWay && rows.some((row) => nameOf(row) === its.holder) ? undefined : rows[0]
})

/** `lasts`: after that, a line that nobody read is taken for lost. */
export const lineIsOut = (chat: string, row: WakeRow, lasts: Duration.Input) =>
  Effect.flatMap(MachineStore, (machine) =>
    machine.transaction((tx) => tx.put("lease", { name: lineLease(chat), holder: nameOf(row), expires_at: timeAfter(tx.at, lasts) })))

export const lineIsNotOut = (chat: string, row: WakeRow) =>
  Effect.flatMap(MachineStore, (machine) => machine.transaction((tx) => tx.remove("lease", { name: lineLease(chat), holder: nameOf(row) })))
