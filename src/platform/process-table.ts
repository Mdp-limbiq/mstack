import type { Effect } from "effect"
import type { Unavailable } from "../core/schema/errors.ts"
import type { FoundProcess } from "../core/services/platform.ts"
import { linuxProcessTable } from "./linux/process-table.ts"
import { macosProcessTable } from "./macos/process-table.ts"

export interface ProcessRow extends FoundProcess {
  readonly parent: number
}

/** How a system says which processes exist. A process that ended and that nobody collected is not in it. */
export interface ProcessTable {
  readonly rows: Effect.Effect<ReadonlyArray<ProcessRow>, Unavailable>
  readonly row: (pid: number) => Effect.Effect<ProcessRow | undefined, Unavailable>
  /** Each one that has `name` in its environment, with its value. */
  readonly marked: (
    name: string
  ) => Effect.Effect<ReadonlyArray<{ readonly row: ProcessRow; readonly value: string }>, Unavailable>
  /** The working folder of each one that can be asked. */
  readonly folders: (pids: ReadonlyArray<number>) => Effect.Effect<ReadonlyMap<number, string>, Unavailable>
  /** Whether it takes the processes that lost their parent. */
  readonly adopts: (row: ProcessRow) => boolean
  /** Bytes, all together. One that ended meanwhile counts as nothing. */
  readonly memory: (pids: ReadonlyArray<number>) => Effect.Effect<number, Unavailable>
  /** False when the computer started again after that moment, so nothing from then is alive. */
  readonly sinceBoot: (startedAt: string) => Effect.Effect<boolean, Unavailable>
  /** What to add to `sh -c <script>` so that `marked` finds it, when the system hides its environment. */
  readonly shellName: (marker: string) => ReadonlyArray<string>
}

export const processTable: ProcessTable = process.platform === "linux" ? linuxProcessTable : macosProcessTable

/** A process and all below it. The ones that lost their parent are still in its group, so the group counts too. */
export const treeOf = (rows: ReadonlyArray<ProcessRow>, pid: number): ReadonlyArray<ProcessRow> => {
  const inside = new Set([pid])
  let before = 0
  while (before !== inside.size) {
    before = inside.size
    for (const row of rows) if (inside.has(row.parent) || row.group === pid) inside.add(row.pid)
  }
  return rows.filter((row) => inside.has(row.pid))
}
