import { Effect } from "effect"
import { uptime } from "node:os"
import { Unavailable } from "../../core/schema/errors.ts"
import { capture } from "../capture.ts"
import type { ProcessRow, ProcessTable } from "../process-table.ts"

// The hour that `ps` prints depends on TZ, and a program that runs for the owner's Mac gets another one.
const fixed = { LC_ALL: "C", TZ: "UTC" }
const columns = "pid=,ppid=,pgid=,stat=,lstart=,args="
const line = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/

export const parseRows = (text: string): ReadonlyArray<ProcessRow> =>
  text.split("\n").flatMap((each) => {
    const [, pid, parent, group, state, startedAt, command] = line.exec(each) ?? []
    if (command === undefined || state!.startsWith("Z")) return []
    return [{
      pid: Number(pid),
      parent: Number(parent),
      group: Number(group),
      startedAt: startedAt!.replace(/\s+/g, " "),
      command: command.trimEnd()
    }]
  })

const ps = (args: ReadonlyArray<string>) =>
  Effect.map(capture("/bin/ps", [...args, "-o", columns], fixed), ({ stdout }) => parseRows(stdout))

const rows = Effect.flatMap(ps(["-axww"]), (all) =>
  all.length > 0
    ? Effect.succeed(all)
    : Effect.fail(new Unavailable({ needs: "ps", says: "it listed no process" })))

/**
 * With `-E`, `ps` prints the environment after the arguments, with nothing between them. Reading it as one text would
 * find every shell and editor that only names the marker, so the arguments are taken out first.
 *
 * The system hides the environment of its own programs, `sh` and `sleep` among them. A shell of ours has the marker as
 * its name (`shellName`), and what it starts is in its group.
 */
export const findMarker = (name: string, command: string, withEnvironment: string): string | undefined => {
  const environment = withEnvironment.startsWith(command) ? withEnvironment.slice(command.length) : ""
  const found = new RegExp(`(?:^| )${name}=(\\S+)`).exec(environment)
  if (found) return found[1]
  return new RegExp(`^(?:\\S*/)?(?:ba|z)?sh -c .* mstack:${name}=(\\S+)$`).exec(command)?.[1]
}

/** `lsof -Fpn`: a line with the pid, and then one with the folder. */
export const parseFolders = (text: string): ReadonlyMap<number, string> => {
  const folders = new Map<number, string>()
  let pid = 0
  for (const each of text.split("\n")) {
    if (each.startsWith("p")) pid = Number(each.slice(1))
    if (each.startsWith("n")) folders.set(pid, each.slice(1))
  }
  return folders
}

export const macosProcessTable: ProcessTable = {
  rows,
  row: (pid) => Effect.map(ps(["-ww", "-p", String(pid)]), (found) => found[0]),
  marked: (name) =>
    Effect.map(Effect.all([rows, ps(["-axwwE"])]), ([plain, full]) => {
      const withEnvironment = new Map(full.map((row) => [row.pid, row]))
      return plain.flatMap((row) => {
        const other = withEnvironment.get(row.pid)
        const value = other?.startedAt === row.startedAt ? findMarker(name, row.command, other.command) : undefined
        return value === undefined ? [] : [{ row, value }]
      })
    }),
  // Its code is 1 when one of them ended meanwhile. In another locale it writes the letters with accents as numbers.
  folders: (pids) =>
    pids.length === 0
      ? Effect.succeed(new Map())
      : Effect.map(
        capture("/usr/sbin/lsof", ["-w", "-n", "-P", "-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"], { LC_ALL: "en_US.UTF-8" }),
        ({ stdout }) => parseFolders(stdout)
      ),
  adopts: (row) => row.pid === 1,
  memory: (pids) =>
    pids.length === 0
      ? Effect.succeed(0)
      : Effect.map(
        capture("/usr/bin/footprint", ["--noCategories", "-f", "bytes", ...pids.flatMap((pid) => ["-p", String(pid)])]),
        ({ stdout }) =>
          [...stdout.matchAll(/^\s*phys_footprint: (\d+) B/gm)].reduce((sum, [, bytes]) => sum + Number(bytes), 0)
      ),
  sinceBoot: (startedAt) =>
    // `ps` gives whole seconds, and the clock is corrected now and then.
    Effect.sync(() => Date.parse(`${startedAt} UTC`) >= Date.now() - uptime() * 1000 - 5000),
  shellName: (marker) => [`mstack:${marker}`]
}
