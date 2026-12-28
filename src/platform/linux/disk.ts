import { Effect } from "effect"
import { dirname } from "node:path"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files } from "../../core/services/platform.ts"
import type { Reads } from "./reads.ts"

export interface Mount {
  readonly at: string
  readonly type: string
}

/** A space, a tab, a line end and a `\` are written there as three digits. */
const written = (text: string) => text.replace(/\\([0-7]{3})/g, (_, digits: string) => String.fromCharCode(Number.parseInt(digits, 8)))

/** `/proc/self/mountinfo`: the folder is the fifth word, and the type the first after a `-` alone. Between them there may be more. */
export const parseMounts = (text: string): ReadonlyArray<Mount> =>
  text.split("\n").flatMap((line) => {
    const words = line.split(" ")
    const type = words[words.indexOf("-", 6) + 1]
    return words.length < 9 || type === undefined ? [] : [{ at: written(words[4]!), type }]
  })

/** The one that a path is in: the longest, and of two in the same folder the last one, that covers the other. */
export const mountOf = (mounts: ReadonlyArray<Mount>, path: string): Mount | undefined =>
  mounts.filter(({ at }) => at === "/" || path === at || path.startsWith(`${at}/`))
    .reduce<Mount | undefined>((best, one) => best === undefined || one.at.length >= best.at.length ? one : best, undefined)

/** `9p` and `drvfs` are the disk of Windows seen from its Linux, and `virtiofs` the one of who runs a virtual machine. */
const ofOthers = new Set([
  "nfs", "nfs4", "cifs", "smb3", "smbfs", "ncpfs", "afs", "coda", "9p", "drvfs", "virtiofs", "vboxsf", "vmhgfs", "prl_fs",
  "ceph", "glusterfs", "lustre", "beegfs", "gpfs", "gfs2", "ocfs2", "orangefs", "davfs", "autofs"
])
/** Programs that show a folder of this computer in another way. Any other one of `fuse` may bring it from anywhere. */
const ofHere = new Set(["fuse.gocryptfs", "fuse.encfs", "fuse.cryfs", "fuse.mergerfs", "fuse.bindfs", "fuse.fuse-overlayfs", "fuse.ntfs-3g", "fuse.ntfs"])

export const isLocalType = (type: string): boolean => !ofOthers.has(type) && (!/^fuse(\.|$)/.test(type) || ofHere.has(type))

/** With its links followed. Of one that is not there yet, the nearest that is. */
const nearest = (path: string): Effect.Effect<string, never, Files> =>
  Effect.flatMap(Files, (files) => Effect.catch(files.real(path), () => dirname(path) === path ? Effect.succeed(path) : nearest(dirname(path))))

export const isLocalDisk = Effect.fnUntraced(function*({ text }: Reads, path: string) {
  const folder = yield* nearest(path)
  const mount = mountOf(parseMounts((yield* text("/proc/self/mountinfo")) ?? ""), folder)
  return mount === undefined
    ? yield* new Unavailable({ needs: `the disk of ${folder}`, says: "/proc/self/mountinfo says something else" })
    : isLocalType(mount.type)
})
