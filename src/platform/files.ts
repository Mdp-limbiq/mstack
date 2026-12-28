import { Effect, Layer, Redacted } from "effect"
import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import * as fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { FileFailed, Files } from "../core/services/platform.ts"
import type { FileInfo } from "../core/services/platform.ts"
import { capture } from "./capture.ts"
import { linuxCopy } from "./linux/copy-folder.ts"
import { macosCopy } from "./macos/copy-folder.ts"

const reasons: Readonly<Record<string, FileFailed["reason"]>> = {
  ENOENT: "NotFound",
  ENOTDIR: "NotFound",
  EEXIST: "Exists",
  ENOTEMPTY: "Exists",
  EACCES: "NoPermission",
  EPERM: "NoPermission",
  EROFS: "NoPermission"
}

const failed = (path: string, error: unknown) => {
  if (error instanceof FileFailed) return error
  const { code = "", message } = error as NodeJS.ErrnoException
  return new FileFailed({ path, reason: reasons[code] ?? "Other", why: message })
}

const attempt = <A>(path: string, work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => failed(path, error) })

const undefinedIfMissing = <A, R>(effect: Effect.Effect<A, FileFailed, R>) =>
  Effect.catchIf(effect, (error) => error.reason === "NotFound", () => Effect.succeed(undefined))

const syncFolder = async (path: string) => {
  const folder = await fs.open(path, "r")
  try {
    await folder.sync()
  } finally {
    await folder.close()
  }
}

const fill = async (path: string, content: string | Uint8Array, mode: number) => {
  const file = await fs.open(path, "wx", mode)
  try {
    // The mask of the user takes bits out of the mode given to `open`.
    await file.chmod(mode)
    await file.writeFile(content)
    await file.sync()
  } finally {
    await file.close()
  }
}

/** Whoever reads sees the old content or the new one, also when this process is killed in the middle. */
const put = async (
  path: string,
  content: string | Uint8Array,
  mode: number,
  place: (from: string, to: string) => Promise<void>
) => {
  await fs.mkdir(dirname(path), { recursive: true })
  const beside = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`)
  try {
    await fill(beside, content, mode)
    await place(beside, path)
    await syncFolder(dirname(path))
  } finally {
    await fs.rm(beside, { force: true })
  }
}

const notPrivate = (path: string, what: string) => new FileFailed({ path, reason: "NoPermission", why: what })

const writeSecret = async (path: string, secret: string) => {
  const folder = dirname(path)
  await fs.mkdir(folder, { recursive: true, mode: 0o700 })
  // Opened first, so that what is looked at is what changes.
  const opened = await fs.open(folder, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    .catch((error: NodeJS.ErrnoException) => {
      throw error.code === "ELOOP" || error.code === "ENOTDIR" ? notPrivate(folder, "it is a link or a file, and not a folder") : error
    })
  try {
    if ((await opened.stat()).uid !== process.getuid!()) throw notPrivate(folder, "the folder is of another user")
    await opened.chmod(0o700)
  } finally {
    await opened.close()
  }
  await put(path, secret, 0o600, fs.rename)
}

const readSecret = async (path: string) => {
  // Without waiting: to open a pipe would last until somebody writes in it.
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const file = await fs.open(path, flags).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "ELOOP" ? notPrivate(path, "it is a link, and a secret is never behind one") : error
  })
  try {
    const found = await file.stat()
    const mode = found.mode & 0o7777
    if (!found.isFile()) throw notPrivate(path, "it is not a normal file")
    if (found.uid !== process.getuid!()) throw notPrivate(path, "it is of another user")
    if (mode !== 0o600) {
      throw notPrivate(path, `its mode is ${mode.toString(8)} and not 600, so somebody else may have read it`)
    }
    return await file.readFile("utf8")
  } finally {
    await file.close()
  }
}

/** A link of the owner to another folder stays a link, and what changes is the file that it names. */
const followed = (path: string) => fs.realpath(path).catch(() => path)

const tail = async (path: string, lines: number) => {
  const file = await fs.open(path, "r")
  try {
    const step = 64 * 1024
    let start = (await file.stat()).size
    let end = Buffer.alloc(0)
    let breaks = 0
    while (start > 0 && breaks <= lines) {
      const size = Math.min(step, start)
      start -= size
      const { buffer, bytesRead } = await file.read(Buffer.alloc(size), 0, size, start)
      const part = buffer.subarray(0, bytesRead)
      for (const byte of part) if (byte === 10) breaks++
      end = Buffer.concat([part, end])
    }
    const all = end.toString("utf8").replace(/\n$/, "").split("\n")
    return lines > 0 ? all.slice(-lines).join("\n") : ""
  } finally {
    await file.close()
  }
}

const info = async (path: string): Promise<FileInfo> => {
  const found = await fs.lstat(path)
  return {
    kind: found.isFile() ? "file" : found.isDirectory() ? "folder" : found.isSymbolicLink() ? "link" : "other",
    size: found.size,
    modifiedAt: found.mtime.toISOString(),
    mode: found.mode & 0o7777
  }
}

const remove = (path: string) => attempt(path, () => fs.rm(path, { recursive: true, force: true, maxRetries: 3 }))

const copyFolder = Effect.fnUntraced(function*(from: string, to: string) {
  const [program, ...args] = process.platform === "linux" ? linuxCopy : macosCopy
  if (yield* undefinedIfMissing(attempt(to, () => fs.lstat(to)))) {
    return yield* new FileFailed({ path: to, reason: "Exists", why: "there is something there already" })
  }
  const source = yield* attempt(from, () => fs.realpath(from))
  yield* attempt(to, () => fs.mkdir(dirname(to), { recursive: true }))
  const beside = join(dirname(to), `.${basename(to)}.${randomUUID()}.tmp`)
  yield* capture(program, [...args, source, beside]).pipe(
    Effect.mapError((error) => new FileFailed({ path: to, reason: "Other", why: error.message })),
    Effect.filterOrFail(
      ({ exitCode }) => exitCode === 0,
      ({ exitCode }) => new FileFailed({ path: to, reason: "Other", why: `cp ended with ${exitCode}` })
    ),
    Effect.andThen(attempt(to, () => fs.rename(beside, to))),
    Effect.ensuring(Effect.ignore(remove(beside)))
  )
})

export const layer = Layer.succeed(Files, {
  read: (path) => attempt(path, () => fs.readFile(path, "utf8")),
  readBytes: (path) => attempt(path, async () => new Uint8Array(await fs.readFile(path))),
  readIfThere: (path) => undefinedIfMissing(attempt(path, () => fs.readFile(path, "utf8"))),
  tail: (path, lines) => attempt(path, () => tail(path, lines)),
  write: (path, content, mode = 0o600) =>
    attempt(path, async () => put(await followed(path), content, mode, fs.rename)),
  writeSecret: (path, secret) => attempt(path, () => writeSecret(path, Redacted.value(secret))),
  readSecret: (path) => undefinedIfMissing(attempt(path, async () => Redacted.make(await readSecret(path)))),
  // A link fails when the name is taken, and a rename would replace it.
  create: (path, content, mode = 0o600) => attempt(path, () => put(path, content, mode, fs.link)),
  append: (path, content) =>
    attempt(path, async () => {
      const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT
      const file = await fs.open(path, flags, 0o600)
      try {
        await file.write(Buffer.from(content))
        await file.sync()
      } finally {
        await file.close()
      }
    }),
  info: (path) => undefinedIfMissing(attempt(path, () => info(path))),
  list: (path) => attempt(path, async () => (await fs.readdir(path)).sort()),
  makeFolder: (path, mode) =>
    attempt(path, async () => {
      await fs.mkdir(path, { recursive: true, ...(mode === undefined ? {} : { mode }) })
    }),
  remove,
  rename: (from, to) => attempt(from, () => fs.rename(from, to)),
  real: (path) => attempt(path, () => fs.realpath(path)),
  copyFolder,
  temporaryFolder: (prefix) =>
    Effect.acquireRelease(
      // The real path: on a Mac the temporary folder is behind a link, and git and the sandbox answer with the real one.
      attempt(prefix, async () => fs.mkdtemp(join(await fs.realpath(tmpdir()), prefix))),
      (path) => Effect.ignore(remove(path))
    )
})
