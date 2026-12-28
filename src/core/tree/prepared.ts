import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { Unavailable } from "../schema/errors.ts"
import { canonical, sha256 } from "../schema/hash.ts"
import type { MstackYaml } from "../schema/records/mstack-yaml.ts"
import type { FileFailed, Files } from "../services/platform.ts"
import { settingsOf } from "../settings.ts"
import { additions } from "./folder.ts"
import { makeRunFolder, runIn } from "./run-folder.ts"
import type { Port, Target, Tools } from "./run-folder.ts"
import { tailOf } from "./tail.ts"

// What `prepare` made, kept once for each content of its inputs: `.mstack/prepared/<hash>/`, with each thing in its
// place and none of the files that git tracks. No run writes there: each one gets a copy.

const ofBatch = "batch."

/**
 * Who has inputs that are not the ones of the base: the change, or `batch.<id>` for the chain of several. One of them may
 * have made it already, with the same inputs, and then the batch takes that one: what that change does is in it anyway.
 */
const ownerOf = Effect.fnUntraced(function*({ files, store }: Tools, folder: string, commit: string) {
  const submitted = yield* store.row("submission", { commit: commit as never })
  if (submitted !== undefined) return submitted.change
  const tip = yield* store.row("batch_member", { link_commit: commit as never })
  if (tip === undefined) return commit
  const members = yield* store.rows("batch_member", { batch: tip.batch, link_commit: { not: null } }, { order: ["position"] })
  if (members.length === 1) return tip.change
  for (const { change } of members) if ((yield* files.info(`${folder}.${change}`)) !== undefined) return change
  return `${ofBatch}${tip.batch}`
})

const isMerged = Effect.fnUntraced(function*({ store }: Tools, owner: string) {
  const row = owner.startsWith(ofBatch)
    ? yield* store.row("batch", { id: owner.slice(ofBatch.length) as never })
    : yield* store.row("change", { name: owner as never })
  return row?.state === "merged"
})

/** Of the inputs that only one open change has, the folder is only of that change: `<hash>.<change>`. */
const folderOf = Effect.fnUntraced(function*(
  tools: Tools,
  { prepare, prepare_inputs = [] }: MstackYaml,
  { base, commit, tree, versions }: {
    readonly base: string
    /** The one of the change, or the last link of a batch. */
    readonly commit: string
    readonly tree: string
    readonly versions: unknown
  }
) {
  const { files, git, project } = tools
  const at = join(project, ".mstack", "prepared")
  const hashOf = (treeish: string) =>
    Effect.map(git.run(project, ["ls-tree", "-r", "-z", "--full-tree", treeish, "--", ...prepare_inputs]), (inputs) =>
      sha256(canonical({ prepare, inputs, versions })))
  const [mine, shared] = yield* Effect.all([hashOf(tree), hashOf(base)])
  if (mine !== shared) return join(at, `${mine}.${yield* ownerOf(tools, join(at, mine), commit)}`)
  const folder = join(at, shared)
  if ((yield* files.info(folder)) !== undefined || (yield* files.info(at)) === undefined) return folder
  // The change that brought these inputs is merged, so what it made is for everybody
  for (const name of (yield* files.list(at)).filter((one) => one.startsWith(`${shared}.`))) {
    if (!(yield* isMerged(tools, name.slice(shared.length + 1)))) continue
    yield* files.rename(join(at, name), folder).pipe(Effect.catchTag("FileFailed", () => Effect.void))
    break
  }
  return folder
})

/** What running it takes: a place of the computer, and where its output goes. */
export interface PlaceToRun {
  readonly log: string
  readonly portBase: Port | undefined
  readonly used: (bytes: number) => Effect.Effect<void, Unavailable>
}

/**
 * Gives the folder, and makes it if nobody did. Undefined when the project has nothing to prepare. `place` is asked for
 * only when something has to run.
 */
export const prepareFor = Effect.fnUntraced(function*<E, R>(
  tools: Tools,
  yaml: MstackYaml,
  target: Target & { readonly base: string; readonly of: string; readonly versions: unknown },
  place: Effect.Effect<PlaceToRun, E, R>
) {
  if (yaml.prepare === undefined) return undefined
  const { files } = tools
  const folder = yield* folderOf(tools, yaml, { base: target.base, commit: target.of, tree: target.tree, versions: target.versions })
  if ((yield* files.info(folder)) !== undefined) return { _tag: "Ready", folder } as const
  return yield* Effect.scoped(Effect.gen(function*() {
    const run = yield* place
    const making = yield* makeRunFolder(tools, target)
    const packages = yield* tools.packages
    const ran = yield* runIn(tools, making, { command: yaml.prepare!, log: run.log, minutes: yaml.checks.timeout_minutes, portBase: run.portBase, packages })
    yield* run.used(ran.peak)
    if (ran.exitCode !== 0) return { _tag: "Failed", ran } as const
    const made = join(dirname(making.clone), `made-${randomUUID()}`)
    yield* files.makeFolder(made, 0o700)
    for (const path of yield* additions(tools, making.clone, target.tree)) {
      const to = join(made, path)
      yield* files.makeFolder(dirname(to))
      yield* files.rename(join(making.clone, path), to)
    }
    yield* files.makeFolder(dirname(folder))
    // Another run may have made it meanwhile, and one is as good as the other
    yield* files.rename(made, folder).pipe(
      Effect.catchIf((error) => error.reason === "Exists", () => Effect.void)
    )
    return { _tag: "Ready", folder } as const
  }))
})

/**
 * Puts a copy of what `prepare` made in a clone. What is there already stays, because git tracks it. All of it is copied
 * at once and then moved to its place, so a link goes as a link, whatever it names and wherever that is.
 */
export const copyPrepared = (files: Files["Service"], from: string, clone: string): Effect.Effect<void, FileFailed> => {
  // In the same disk, and where git does not look at it
  const copy = join(clone, ".git", `prepared-${randomUUID()}`)
  const place = (source: string, target: string): Effect.Effect<void, FileFailed> =>
    Effect.gen(function*() {
      for (const name of yield* files.list(source)) {
        const [its, there] = [join(source, name), join(target, name)]
        const taken = yield* files.info(there)
        if (taken === undefined) yield* files.rename(its, there)
        else if (taken.kind === "folder" && (yield* files.info(its))?.kind === "folder") yield* place(its, there)
      }
    })
  return files.copyFolder(from, copy).pipe(
    Effect.andThen(place(copy, clone)),
    Effect.ensuring(Effect.ignore(files.remove(copy)))
  )
}

/** For whoever needs the folder and not a result: that it could not be made is all that there is to say. */
export const orUnavailable = (files: Files["Service"], log: string, command: string, yaml: MstackYaml) =>
  Effect.flatMap(tailOf(files, log, settingsOf(yaml).kept), (tail) =>
    Effect.fail(new Unavailable({ needs: `prepare: ${command}`, says: `it failed. The log is ${log}\n${tail}` })))
