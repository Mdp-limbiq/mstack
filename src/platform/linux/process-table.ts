import { Effect } from "effect"
import { Unavailable } from "../../core/schema/errors.ts"
import type { ProcessRow, ProcessTable } from "../process-table.ts"
import { systemReads } from "./reads.ts"
import type { Reads } from "./reads.ts"

/** The name of the program is in brackets and may have spaces and brackets, so the fields are counted after the last one. */
export const parseStat = (stat: string, boot: string, cmdline: string): ProcessRow | undefined => {
  const open = stat.indexOf("(")
  const close = stat.lastIndexOf(")")
  const fields = stat.slice(close + 2).split(" ")
  const [state, parent, group] = fields
  const ticks = fields[19]
  if (ticks === undefined || state === "Z" || state === "X") return undefined
  return {
    pid: Number(stat.slice(0, open)),
    parent: Number(parent),
    group: Number(group),
    // The ticks are counted from the start of the computer, so alone they would mean something else after another one.
    startedAt: `${boot}/${ticks}`,
    command: cmdline.replace(/\0+$/, "").replaceAll("\0", " ") || stat.slice(open, close + 1)
  }
}

const kilobytes = (text: string | undefined, name: string): number | undefined => {
  const found = new RegExp(`^${name}:\\s+(\\d+) kB$`, "m").exec(text ?? "")?.[1]
  return found === undefined ? undefined : Number(found) * 1024
}

/**
 * Of one process, in bytes. What several share is divided between them, and what was moved to the disk counts too. Some
 * kernels do not give that: then it is what it has in memory, that counts what is shared once for each one.
 */
export const parseUse = (rollup: string | undefined, status: string | undefined): number => {
  const shared = kilobytes(rollup, "Pss")
  return shared === undefined ? kilobytes(status, "VmRSS") ?? 0 : shared + (kilobytes(rollup, "SwapPss") ?? 0)
}

const atOnce = { concurrency: 32 }

export const processTableOf = ({ link, names, text }: Reads): ProcessTable => {
  const boot = Effect.map(text("/proc/sys/kernel/random/boot_id"), (id) => (id ?? "").trim())
  const row = (pid: number, bootId: string) =>
    Effect.map(
      Effect.all([text(`/proc/${pid}/stat`), text(`/proc/${pid}/cmdline`)]),
      ([stat, cmdline]) => stat === undefined ? undefined : parseStat(stat, bootId, cmdline ?? "")
    )
  const rows = Effect.gen(function*() {
    const pids = (yield* names("/proc")).filter((name) => /^\d+$/.test(name))
    if (pids.length === 0) return yield* new Unavailable({ needs: "/proc", says: "it has no process" })
    const bootId = yield* boot
    const found = yield* Effect.forEach(pids, (pid) => row(Number(pid), bootId), atOnce)
    return found.filter((each) => each !== undefined)
  })
  return {
    rows,
    row: (pid) => Effect.flatMap(boot, (bootId) => row(pid, bootId)),
    marked: (name) =>
      Effect.gen(function*() {
        const found = yield* Effect.forEach(yield* rows, (each) =>
          Effect.map(text(`/proc/${each.pid}/environ`), (environment) => {
            const entry = environment?.split("\0").find((one) => one.startsWith(`${name}=`))
            return entry === undefined ? [] : [{ row: each, value: entry.slice(name.length + 1) }]
          }), atOnce)
        return found.flat()
      }),
    folders: (pids) =>
      Effect.map(
        Effect.forEach(pids, (pid) => Effect.map(link(`/proc/${pid}/cwd`), (folder) => [pid, folder] as const), atOnce),
        (found) => new Map(found.flatMap(([pid, folder]) => folder === undefined ? [] : [[pid, folder.replace(/ \(deleted\)$/, "")] as const]))
      ),
    // With systemd, the one of the user takes them and not the first of all.
    adopts: (row) => row.pid === 1 || /^\S*systemd --user(?: |$)/.test(row.command),
    memory: (pids) =>
      Effect.map(
        Effect.forEach(pids, (pid) =>
          Effect.gen(function*() {
            const rollup = yield* text(`/proc/${pid}/smaps_rollup`)
            return parseUse(rollup, rollup ? undefined : yield* text(`/proc/${pid}/status`))
          }), atOnce),
        (all) => all.reduce((sum, one) => sum + one, 0)
      ),
    sinceBoot: (startedAt) => Effect.map(boot, (bootId) => startedAt.startsWith(`${bootId}/`)),
    shellName: () => []
  }
}

export const linuxProcessTable: ProcessTable = processTableOf(systemReads)
