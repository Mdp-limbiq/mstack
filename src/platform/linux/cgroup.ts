import { Effect } from "effect"
import { basename, join } from "node:path"
import type { Reads } from "./reads.ts"

// A server may give a program less than the whole computer: a container, or a limit of systemd. It is written in the
// folders of its cgroup and of the ones above, and each one counts. With the first version of cgroups nothing is read here,
// and the figures are the ones of the computer.

const root = "/sys/fs/cgroup"

/** The unit of a project has a limit that mstack gave it, so for what mstack may use of the computer it does not count. */
const isOurs = (folder: string) => /^mstack@.*\.service$/.test(basename(folder))

/** The folders of the cgroup of this process, from the first of all down to its own. */
export const foldersOf = (procCgroup: string): ReadonlyArray<string> => {
  const own = /^0::(\/.*)$/m.exec(procCgroup)?.[1]
  // One that is above what this container sees has no folder here
  if (own === undefined) return []
  const names = own.split("/").filter((name) => name !== "")
  return names.includes("..") ? [root] : [root, ...names.map((_, at) => join(root, ...names.slice(0, at + 1)))]
}

const numberIn = (text: string | undefined): number | undefined => /^\d+$/.test(text?.trim() ?? "") ? Number(text) : undefined

/** What it can use of a processor: `200000 100000` is two of them. */
export const parseCpu = (cpuMax: string | undefined): number | undefined => {
  const [, quota, period] = /^(\d+) (\d+)$/.exec(cpuMax?.trim() ?? "") ?? []
  return quota === undefined || Number(period) === 0 ? undefined : Number(quota) / Number(period)
}

/** What the kernel would take back before it says that there is no more: copies of files, and its own notes about them. */
const canGo = (stat: string | undefined): number =>
  ["active_file", "inactive_file", "slab_reclaimable"]
    .reduce((sum, name) => sum + Number(new RegExp(`^${name} (\\d+)$`, "m").exec(stat ?? "")?.[1] ?? 0), 0)

export interface Limits {
  /** In bytes, the least of what is allowed. Undefined when nobody said a limit. */
  readonly memory: number | undefined
  /** In bytes, what is left of the limit that is nearest. */
  readonly left: number | undefined
  readonly cores: number | undefined
}

const least = (all: ReadonlyArray<number | undefined>): number | undefined => {
  const said = all.filter((one) => one !== undefined)
  return said.length === 0 ? undefined : Math.min(...said)
}

export const limitsOf = Effect.fnUntraced(function*({ text }: Reads) {
  const all = yield* Effect.forEach(foldersOf((yield* text("/proc/self/cgroup")) ?? ""), (folder) =>
    Effect.gen(function*() {
      const [max, high, current, stat, cpu] = yield* Effect.all(
        ["memory.max", "memory.high", "memory.current", "memory.stat", "cpu.max"].map((name) => text(join(folder, name)))
      )
      const memory = least([numberIn(max), numberIn(high)])
      const used = numberIn(current)
      return {
        memory: isOurs(folder) ? undefined : memory,
        left: memory === undefined || used === undefined ? undefined : Math.max(0, memory - Math.max(0, used - canGo(stat))),
        cores: parseCpu(cpu)
      }
    }))
  return { memory: least(all.map((one) => one.memory)), left: least(all.map((one) => one.left)), cores: least(all.map((one) => one.cores)) } satisfies Limits
})
