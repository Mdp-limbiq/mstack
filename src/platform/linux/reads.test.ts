import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { Platform, Processes } from "../../core/services/platform.ts"
import { bubblewrapLacks, howToInstall } from "./bubblewrap.ts"
import { foldersOf, parseCpu } from "./cgroup.ts"
import { isLocalType, mountOf, parseMounts } from "./disk.ts"
import { layerLinux, Linux } from "./fixtures/linux.ts"
import { cgroupOfUnit, meminfo, server, stalls } from "./fixtures/server.ts"
import { parseStalls, pressureOf } from "./memory.ts"
import { parseUse, processTableOf } from "./process-table.ts"
import type { Reads } from "./reads.ts"

const gibibyte = 1024 ** 3

/** Each test has a server of its own. */
const onLinux = <A, E>(name: string, work: Effect.Effect<A, E, Platform | Linux | Processes>, screen: Readonly<Record<string, string>> = {}) =>
  it.effect(name, () => Effect.suspend(() => Effect.provide(work, layerLinux("/home/ana", { screen }))))

describe("the memory", () => {
  onLinux("is the one of the computer, and what is free counts what only holds copies of files", Effect.gen(function*() {
    expect(yield* (yield* Platform).memory).toEqual({ total: 16 * gibibyte, free: 10 * gibibyte, pressure: "none" })
  }))

  onLinux("is under pressure when programs wait for it, or when almost nothing is left", Effect.gen(function*() {
    const { files } = yield* Linux
    const { memory } = yield* Platform
    const pressure = Effect.map(memory, (now) => now.pressure)
    files.set("/proc/pressure/memory", stalls("12.40", "3.10"))
    expect(yield* pressure).toBe("some")
    files.set("/proc/pressure/memory", stalls("55.02", "31.90"))
    expect(yield* pressure).toBe("high")
    files.set("/proc/pressure/memory", stalls("0.00", "0.00"))
    files.set("/proc/meminfo", meminfo(1.5))
    expect(yield* pressure).toBe("some")
    // A kernel that does not count the waits still says what is free
    files.delete("/proc/pressure/memory")
    files.set("/proc/meminfo", meminfo(0.5))
    expect(yield* pressure).toBe("high")
  }))

  it("has its edges where the comment says", () => {
    expect([1 / 8, 0.124, 1 / 20, 0.049].map((part) => pressureOf(part, undefined))).toEqual(["none", "some", "some", "high"])
    expect(pressureOf(1, { some: 9.99, full: 9.99 })).toBe("none")
    expect(pressureOf(1, { some: 10, full: 9.99 })).toBe("some")
    expect(pressureOf(1, { some: 10, full: 10 })).toBe("high")
    expect(parseStalls("some avg10=1.50 avg60=0.00 avg300=0.00 total=1\n")).toEqual({ some: 1.5, full: 0 })
    expect(parseStalls("")).toBeUndefined()
  })

  onLinux("is the limit of a container when it has one, less what is used and cannot be taken back", Effect.gen(function*() {
    const { files } = yield* Linux
    files.set("/proc/self/cgroup", "0::/\n")
    files.set("/sys/fs/cgroup/memory.max", `${4 * gibibyte}\n`)
    files.set("/sys/fs/cgroup/memory.high", "max\n")
    files.set("/sys/fs/cgroup/memory.current", `${3 * gibibyte}\n`)
    files.set("/sys/fs/cgroup/memory.stat", `anon ${gibibyte}\nfile ${2 * gibibyte}\ninactive_file ${gibibyte}\nactive_file ${gibibyte / 2}\nslab_reclaimable 0\n`)
    expect(yield* (yield* Platform).memory).toEqual({ total: 4 * gibibyte, free: 2.5 * gibibyte, pressure: "none" })
  }))

  onLinux("is the same for each project: the limit of its own unit says only what is left", Effect.gen(function*() {
    const { files } = yield* Linux
    files.set(`${cgroupOfUnit}/memory.max`, `${12 * gibibyte}\n`)
    files.set(`${cgroupOfUnit}/memory.current`, `${11.5 * gibibyte}\n`)
    files.set("/sys/fs/cgroup/user.slice/memory.max", "max\n")
    expect(yield* (yield* Platform).memory).toEqual({ total: 16 * gibibyte, free: 0.5 * gibibyte, pressure: "high" })
    files.set("/sys/fs/cgroup/user.slice/memory.high", `${8 * gibibyte}\n`)
    expect((yield* (yield* Platform).memory).total).toBe(8 * gibibyte)
  }))

  onLinux("is not known when the kernel says something else", Effect.gen(function*() {
    const { files } = yield* Linux
    files.set("/proc/meminfo", "MemTotal:       16384000 kB\n")
    expect(yield* Effect.flip((yield* Platform).memory)).toMatchObject({ _tag: "Unavailable" })
  }))
})

describe("the processors", () => {
  onLinux("are the ones of the computer, or the part that it was given", Effect.gen(function*() {
    const { files } = yield* Linux
    const { load } = yield* Platform
    expect(yield* load).toEqual({ cores: 8, lastMinute: 0.52 })
    files.set("/sys/fs/cgroup/user.slice/cpu.max", "250000 100000\n")
    expect((yield* load).cores).toBe(2)
    files.set(`${cgroupOfUnit}/cpu.max`, "50000 100000\n")
    expect((yield* load).cores).toBe(1)
    files.set("/proc/loadavg", "?")
    expect(yield* Effect.flip(load)).toMatchObject({ _tag: "Unavailable" })
  }))

  it("finds the folders of its cgroup, and none with the first version of them", () => {
    expect(foldersOf("0::/a.slice/b.service\n")).toEqual(["/sys/fs/cgroup", "/sys/fs/cgroup/a.slice", "/sys/fs/cgroup/a.slice/b.service"])
    expect(foldersOf("0::/../../x\n")).toEqual(["/sys/fs/cgroup"])
    expect(foldersOf("12:memory:/user.slice\n1:name=systemd:/user.slice/x\n")).toEqual([])
    expect([parseCpu("max 100000\n"), parseCpu(undefined), parseCpu("150000 100000\n")]).toEqual([undefined, undefined, 1.5])
  })
})

describe("a disk", () => {
  const mounts = parseMounts(server["/proc/self/mountinfo"]!)

  it("is the one that is nearest, whatever its name has", () => {
    expect(mountOf(mounts, "/home/ana")).toEqual({ at: "/", type: "ext4" })
    expect(mountOf(mounts, "/srv/team/x")?.type).toBe("nfs4")
    expect(mountOf(mounts, "/srv/teams")?.type).toBe("ext4")
    expect(mountOf(mounts, "/srv/team/this one/x")).toEqual({ at: "/srv/team/this one", type: "xfs" })
    // The second one covers the first
    expect(mountOf([...mounts, { at: "/srv/team", type: "ext4" }], "/srv/team")?.type).toBe("ext4")
    expect(mountOf([], "/")).toBeUndefined()
  })

  it("of another computer is told apart", () => {
    expect(["ext4", "xfs", "btrfs", "zfs", "overlay", "tmpfs", "fuseblk", "fuse.gocryptfs"].filter((type) => !isLocalType(type))).toEqual([])
    expect(["nfs", "nfs4", "cifs", "9p", "fuse.sshfs", "fuse.rclone", "fuse", "virtiofs"].filter(isLocalType)).toEqual([])
  })

  onLinux("of a folder that is not there yet is the one where it would be", Effect.gen(function*() {
    const { files } = yield* Linux
    const { isLocalDisk } = yield* Platform
    expect(yield* isLocalDisk("/no such folder/yet")).toBe(true)
    files.set("/proc/self/mountinfo", "30 1 0:51 / / rw shared:1 - nfs 10.0.0.2:/ rw\n")
    expect(yield* isLocalDisk("/no such folder/yet")).toBe(false)
    files.set("/proc/self/mountinfo", "")
    expect(yield* Effect.flip(isLocalDisk("/"))).toMatchObject({ _tag: "Unavailable" })
  }))
})

describe("the hour", () => {
  const withZone = <A, E, R>(zone: string | undefined, work: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const before = process.env["TZ"]
        if (zone === undefined) delete process.env["TZ"]
        else process.env["TZ"] = zone
        return before
      }),
      () => work,
      (before) =>
        Effect.sync(() => {
          if (before === undefined) delete process.env["TZ"]
          else process.env["TZ"] = before
        })
    )

  onLinux("is of TZ, or of the link, or of the file of Debian", Effect.gen(function*() {
    const { files, links } = yield* Linux
    const { timeZone } = yield* Platform
    expect(yield* withZone(":Asia/Tokyo", timeZone)).toBe("Asia/Tokyo")
    links.set("/etc/localtime", "../usr/share/zoneinfo/Europe/Madrid")
    expect(yield* withZone(undefined, timeZone)).toBe("Europe/Madrid")
    links.delete("/etc/localtime")
    expect(yield* withZone("nowhere", timeZone)).toBe("America/Santiago")
    files.delete("/etc/timezone")
    expect(() => new Intl.DateTimeFormat("en", { timeZone: Effect.runSync(withZone(undefined, timeZone)) })).not.toThrow()
  }))
})

describe("the table of processes", () => {
  const boot = "3f0c2a52-6f0b-4f0e-9d41-0f3f5a6f2b11"
  const stat = (pid: number, name: string, state: string, parent: number, group: number, ticks: number) =>
    `${pid} (${name}) ${state} ${parent} ${group} ${group} 0 -1 4194560 1204 88 0 0 12 4 0 0 20 0 11 0 ${ticks} 1125842944 14210 18446744073709551615 1 1 0 0 0\n`
  const files: Readonly<Record<string, string>> = {
    "/proc/sys/kernel/random/boot_id": `${boot}\n`,
    "/proc/meminfo": meminfo(4),
    "/proc/1/stat": stat(1, "systemd", "S", 0, 1, 3),
    "/proc/1/cmdline": "/sbin/init\0",
    "/proc/2/stat": stat(2, "kthreadd", "S", 0, 0, 3),
    "/proc/2/cmdline": "",
    "/proc/700/stat": stat(700, "systemd", "S", 1, 700, 900),
    "/proc/700/cmdline": "/usr/lib/systemd/systemd\0--user\0",
    "/proc/810/stat": stat(810, "node (a) b", "R", 700, 810, 1200),
    "/proc/810/cmdline": "node\0/opt/my mstack/x.mjs\0",
    "/proc/810/environ": "HOME=/home/ana\0MSTACK_SESSION=a:b\0NOT_MSTACK_SESSION=c\0",
    "/proc/810/smaps_rollup": "5581a3c00000-7ffd1a1fe000 ---p 00000000 00:00 0      [rollup]\nRss:               90000 kB\nPss:               70000 kB\nPss_Dirty:         60000 kB\nSwap:               2000 kB\nSwapPss:            1000 kB\n",
    "/proc/811/stat": stat(811, "sh", "S", 810, 810, 1201),
    "/proc/811/cmdline": "sh\0-c\0echo MSTACK_SESSION=z\0",
    "/proc/811/environ": "HOME=/home/ana\0",
    "/proc/811/status": "Name:\tsh\nVmPeak:\t    2892 kB\nVmRSS:\t    1500 kB\nThreads:\t1\n",
    "/proc/812/stat": stat(812, "sh", "Z", 810, 810, 1202)
  }
  const reads: Reads = {
    text: (path) => Effect.sync(() => files[path]),
    names: () => Effect.succeed(["1", "2", "700", "810", "811", "812", "813", "meminfo", "self", "sys"]),
    link: (path) => Effect.succeed(path === "/proc/811/cwd" ? "/home/ana/work (deleted)" : path === "/proc/810/cwd" ? "/home/ana" : undefined)
  }
  const table = processTableOf(reads)

  it.effect("has who is alive, and not the one that ended or that went away meanwhile", () =>
    Effect.gen(function*() {
      const rows = yield* table.rows
      expect(rows.map(({ pid }) => pid)).toEqual([1, 2, 700, 810, 811])
      expect(yield* table.row(810)).toEqual({ pid: 810, parent: 700, group: 810, startedAt: `${boot}/1200`, command: "node /opt/my mstack/x.mjs" })
      expect((yield* table.row(2))?.command).toBe("(kthreadd)")
      expect(yield* table.row(812)).toBeUndefined()
      expect(rows.filter(table.adopts).map(({ pid }) => pid)).toEqual([1, 700])
    }))

  it.effect("finds who has a variable, and not who names it", () =>
    Effect.gen(function*() {
      expect((yield* table.marked("MSTACK_SESSION")).map(({ row, value }) => [row.pid, value])).toEqual([[810, "a:b"]])
    }))

  it.effect("says the folder of each one, also of one that was deleted", () =>
    Effect.gen(function*() {
      expect([...yield* table.folders([1, 810, 811])]).toEqual([[810, "/home/ana"], [811, "/home/ana/work"]])
    }))

  it.effect("adds what each one has, and what it has in the disk", () =>
    Effect.gen(function*() {
      expect(yield* table.memory([810])).toBe(71_000 * 1024)
      // It does not say what it shares, so all that it has counts. The one that went away is nothing
      expect(yield* table.memory([810, 811, 813])).toBe(72_500 * 1024)
      expect(parseUse(undefined, undefined)).toBe(0)
    }))

  it.effect("tells a process of before the computer started again", () =>
    Effect.gen(function*() {
      expect(yield* table.sinceBoot(`${boot}/1200`)).toBe(true)
      expect(yield* table.sinceBoot("another/1200")).toBe(false)
    }))

  it.effect("without /proc it is not an empty list", () =>
    Effect.gen(function*() {
      const none = processTableOf({ ...reads, names: () => Effect.succeed([]) })
      expect(yield* Effect.flip(none.rows)).toMatchObject({ _tag: "Unavailable", needs: "/proc" })
    }))
})

describe("what the sandbox of dsh needs", () => {
  const lacks = Effect.gen(function*() {
    const { files } = yield* Linux
    return yield* bubblewrapLacks({ text: (path) => Effect.sync(() => files.get(path)), names: () => Effect.succeed([]), link: () => Effect.succeed(undefined) })
  })
  const denied = { says: "bwrap: setting up uid map: Permission denied", left: 100 }

  onLinux("is there when bubblewrap starts with what dsh asks", Effect.gen(function*() {
    expect(yield* lacks).toBeUndefined()
    expect((yield* Linux).asked).toEqual(["bwrap --ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent -- true"])
  }))

  onLinux("is told with the command of each system when it is not installed", Effect.gen(function*() {
    const linux = yield* Linux
    linux.has = []
    expect(yield* lacks).toEqual({ says: "bubblewrap is not installed", fix: "sudo apt-get install bubblewrap" })
    expect(howToInstall("NAME=\"Rocky Linux\"\nID=\"rocky\"\nID_LIKE=\"rhel centos fedora\"\n")).toBe("sudo dnf install bubblewrap")
    expect(howToInstall("ID=\"opensuse-leap\"\nID_LIKE=\"suse opensuse\"\n")).toBe("sudo zypper install bubblewrap")
    expect(howToInstall("ID=manjaro\nID_LIKE=arch\n")).toBe("sudo pacman -S bubblewrap")
    expect(howToInstall(undefined)).toContain("`bubblewrap`")
  }))

  onLinux("is told by its reason when the system does not let it start", Effect.gen(function*() {
    const { files, refuses } = yield* Linux
    refuses.set("bwrap", denied)
    expect((yield* lacks)?.says).toContain("Permission denied")
    files.set("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "1\n")
    expect(yield* lacks).toMatchObject({ says: expect.stringContaining("AppArmor"), fix: expect.stringContaining("apparmor_parser -r") })
    files.set("/proc/sys/kernel/unprivileged_userns_clone", "0\n")
    expect((yield* lacks)?.fix).toContain("kernel.unprivileged_userns_clone = 1")
    files.set("/proc/sys/user/max_user_namespaces", "0\n")
    expect((yield* lacks)?.fix).toContain("user.max_user_namespaces")
  }))

  onLinux("knows a container that cannot mount /proc", Effect.gen(function*() {
    (yield* Linux).refuses.set("bwrap", { says: "bwrap: Can't mount proc on /newroot/proc: Operation not permitted", left: 1 })
    expect((yield* lacks)?.fix).toContain("--privileged")
  }))
})
