import { FsError, fsErrorFromErrno, FsTargetKey } from "@deepseek-ai/dsh-fs"
import type { FsDirEntry, FsInfo, FsPathInfo, FsTarget } from "@deepseek-ai/dsh-fs"
import { SandboxedFileSystem } from "@deepseek-ai/dsh-fs-sandbox"
import { readdir } from "node:fs/promises"
import { heldPlaces, whyNotRead } from "./denied.ts"
import { holdSame, withoutLinks, withPlainName } from "./same.ts"

type Changes = Pick<SandboxedFileSystem, "writeText" | "writeBytes" | "editText" | "patchText" | "deleteFile">
/** What each one takes after the file. */
type Rest<Name extends keyof Changes> = Parameters<Changes[Name]> extends [FsTarget, ...infer Others] ? Others : never

/** The files of dsh, that also refuse to read a secret. It takes the place of the row `fs-sandbox`. */
export default class ClosedFiles extends SandboxedFileSystem {
  private readonly places = heldPlaces()

  private readable(target: FsTarget): FsTarget {
    // As it was asked, and where dsh found that it leads: this one is what is going to be read
    const places = this.places()
    const reason = whyNotRead(target.displayPath, places) ?? whyNotRead(this.processPath(target), places)
    if (reason === undefined) return target
    throw new FsError(`cannot read "${target.displayPath}": ${reason}`, "FS_SANDBOX_DENIED")
  }

  /** What was looked at, to read it, also when a role changes the path in between. */
  private async same(asked: FsTarget): Promise<AsyncDisposable & { readonly target: FsTarget }> {
    const { displayPath, targetKey } = this.readable(asked)
    const held = await holdSame(targetKey, displayPath)
    return {
      target: { displayPath, targetKey: FsTargetKey(held.path) },
      [Symbol.asyncDispose]: () => held[Symbol.asyncDispose]()
    }
  }

  override async stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined> {
    await using same = await this.same(target)
    return await super.stat(same.target, signal)
  }

  override async lstat(path: string, options?: { cwd?: string }, signal?: AbortSignal): Promise<FsPathInfo | undefined> {
    this.readable(await this.resolve(path, options))
    return super.lstat(path, options, signal)
  }

  override async readText(target: FsTarget, signal?: AbortSignal): Promise<string> {
    await using same = await this.same(target)
    return await super.readText(same.target, signal)
  }

  override async streamText(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>> {
    this.readable(target)
    return this.parts(target, signal)
  }

  /** The file is opened when somebody asks for the first part, and held until the last one. */
  private async *parts(target: FsTarget, signal?: AbortSignal): AsyncGenerator<string> {
    await using same = await this.same(target)
    yield* await super.streamText(same.target, signal)
  }

  override async readBytes(target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array> {
    await using same = await this.same(target)
    return await super.readBytes(same.target, signal, maxBytes)
  }

  override async readByteRange(
    target: FsTarget,
    range: { offset: number; length: number },
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    await using same = await this.same(target)
    return await super.readByteRange(same.target, range, signal)
  }

  override async listDir(target: FsTarget, signal?: AbortSignal): Promise<Array<FsDirEntry>> {
    // dsh gives each one with its path, that has to be the plain one. The names come from the folder that was looked at
    const entries = await super.listDir(this.readable(target), signal)
    await using same = await this.same(target)
    const names = new Set(
      await readdir(same.target.targetKey).catch((error: unknown) => {
        throw fsErrorFromErrno("list", target.displayPath, error)
      })
    )
    return entries.filter(({ name }) => names.has(name))
  }

  override async watch(target: FsTarget, changed: (error?: Error) => void, signal: AbortSignal): Promise<() => Promise<void>> {
    return super.watch(this.readable(target), changed, signal)
  }

  // ---- what changes a file reads it first, and what it had goes in the answer

  /** dsh looks again at where the path leads, and by this name it leads nowhere else. Linux has no name that serves to write. */
  private change<T>(target: FsTarget, make: (same: FsTarget) => Promise<T>): Promise<T> {
    if (process.platform === "linux") return make(target)
    return withPlainName(async () => make({ ...target, displayPath: withoutLinks(this.processPath(target)) }))
  }

  override async writeText(target: FsTarget, ...rest: Rest<"writeText">) {
    return this.change(target, (same) => super.writeText(same, ...rest))
  }

  override async writeBytes(target: FsTarget, ...rest: Rest<"writeBytes">) {
    return this.change(target, (same) => super.writeBytes(same, ...rest))
  }

  override async editText(target: FsTarget, ...rest: Rest<"editText">) {
    return this.change(target, (same) => super.editText(same, ...rest))
  }

  override async patchText(target: FsTarget, ...rest: Rest<"patchText">) {
    return this.change(target, (same) => super.patchText(same, ...rest))
  }

  override async deleteFile(target: FsTarget, ...rest: Rest<"deleteFile">) {
    return this.change(target, (same) => super.deleteFile(same, ...rest))
  }

  override async moveFile(...[from, to, ...rest]: Parameters<SandboxedFileSystem["moveFile"]>) {
    return this.change(from, (source) => this.change(to, (destination) => super.moveFile(source, destination, ...rest)))
  }
}
