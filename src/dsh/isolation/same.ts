import { FsError, fsErrorFromErrno } from "@deepseek-ai/dsh-fs"
import { existsSync } from "node:fs"
import { open, readlink } from "node:fs/promises"
import type { FileHandle } from "node:fs/promises"

// Between the look at a path and the read of it, a role can put a link in the place of one of its folders. What is read
// has to be what was looked at, so it is opened by a name that no link can turn.

/** Before a whole path, a Mac opens it only if there is no link in it. */
const noLinks = "/.nofollow"

/** On a Mac, the name of a path that stops being good if a link gets into it. It serves to write too. */
export const withoutLinks = (path: string): string => {
  if (path.startsWith(`${noLinks}/`)) return path
  if (existsSync(`${noLinks}/`)) return noLinks + path
  throw new FsError(`cannot open "${path}": this version of macOS cannot refuse the links in a path`, "FS_IO_ERROR")
}

/** What a model is told has the path as everybody writes it. */
export const withPlainName = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work()
  } catch (error) {
    if (!(error instanceof FsError) || !error.message.includes(`${noLinks}/`)) throw error
    throw new FsError(error.message.replaceAll(`${noLinks}/`, "/"), error.code, { cause: error.cause })
  }
}

/** Linux: opens a file only to hold it, whatever it is. Node has no name for it. */
const onlyHold = 0o10000000
const nothingThere = "/proc/self/fd/-1"

export interface Same extends AsyncDisposable {
  /** Opens the file that `path` was when it was held, and no other. It is good until this is let go. */
  readonly path: string
}

/** `path` has no link in it: it is where dsh found that the asked one leads. `shown` is for who reads the error. */
export const holdSame = async (path: string, shown: string): Promise<Same> => {
  if (process.platform !== "linux") return { path: withoutLinks(path), [Symbol.asyncDispose]: async () => {} }
  let file: FileHandle
  try {
    file = await open(path, onlyHold)
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === "ENOENT" || code === "ENOTDIR") return { path: nothingThere, [Symbol.asyncDispose]: async () => {} }
    throw fsErrorFromErrno("read", shown, error)
  }
  // Linux knows where a held file is
  const same = `/proc/self/fd/${file.fd}`
  if ((await readlink(same)) === path) return { path: same, [Symbol.asyncDispose]: () => file.close() }
  await file.close()
  throw new FsError(`cannot read "${shown}": it changed while it was opened`, "FS_IO_ERROR")
}
