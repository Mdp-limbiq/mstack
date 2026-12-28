import { Effect, Schema, Semaphore } from "effect"
import { join } from "node:path"
import { Place } from "../../core/program/place.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files } from "../../core/services/platform.ts"
import { foldersMissing } from "./folders.ts"

// `~/.mstack/setup.json`: what `--install` wrote, so that `--remove` takes out that and nothing else.

const OwnerFile = Schema.Struct({
  path: Schema.String,
  /** As it was before mstack, or null when there was none. */
  before: Schema.NullOr(Schema.String),
  /** As mstack left it. The owner may have changed it after that. */
  written: Schema.String
})
export type OwnerFile = typeof OwnerFile.Type

const Service = Schema.Struct({
  name: Schema.String,
  /** The folder of its project. Null for the notifier. */
  project: Schema.NullOr(Schema.String)
})

/** What `supervise --stop` and `--pause` ask. */
const Wanted = Schema.Literals(["run", "pause", "stop"])
export type Wanted = typeof Wanted.Type

const RunsWith = Schema.Struct({
  node: Schema.String,
  env: Schema.Record(Schema.String, Schema.String)
})
export type RunsWith = typeof RunsWith.Type

const Copy = Schema.Struct({
  store: Schema.String,
  copy: Schema.String,
  /** Of the store when it was copied. */
  version: Schema.Int,
  /** When it was copied. */
  at: Schema.String
})
export type Copy = typeof Copy.Type

/** An upgrade that began and did not end. The release that it left is the `release` of the receipt. */
const Upgrade = Schema.Struct({
  /** The release that came. */
  to: Schema.String,
  /** Nothing of mstack ran at that moment, so a sign of life after it is of a project that works again. */
  since: Schema.String,
  /** The release that the services run with, if this is as far as it got. */
  runs: Schema.String,
  /** What to go back to. */
  copies: Schema.Array(Copy)
})
export type Upgrade = typeof Upgrade.Type

export const Receipt = Schema.Struct({
  format: Schema.Literal("2.0"),
  /** The release that is installed. */
  release: Schema.String,
  services: Schema.Array(Service),
  /** The `hooks.json` of Codex. */
  codex: Schema.NullOr(OwnerFile),
  /** The folder of the hooks of Claude Code. */
  claude: Schema.NullOr(Schema.String),
  /** That were not there, and that go if nobody put anything in them. The ones above first. */
  folders: Schema.Array(Schema.String),
  /** What the services were given. It is not worked out again in each call: a terminal and a chat have different PATHs. */
  runsWith: Schema.NullOr(RunsWith),
  /**
   * The projects that `setup` is stopping now, and what somebody had asked of each one before. It is here before their
   * `stop` is written, so that who comes after a `setup` that was killed does not take that `stop` for the owner's.
   * `of_retire`: the pause was of a `mstack retire`, and not of a person.
   */
  stopping: Schema.Array(Schema.Struct({ ...Service.fields, project: Schema.String, wanted: Wanted, of_retire: Schema.optionalKey(Schema.Boolean) })),
  upgrade: Schema.NullOr(Upgrade)
})
export type Receipt = typeof Receipt.Type

export const noReceipt: Receipt = { format: "2.0", release: "", services: [], codex: null, claude: null, folders: [], runsWith: null, stopping: [], upgrade: null }

const Text = Schema.fromJsonString(Receipt)
export const receiptPath = Effect.map(Place, ({ mstackHome }) => join(mstackHome, "setup.json"))

/** Undefined when nothing was installed. */
export const readReceipt = Effect.gen(function*() {
  const path = yield* receiptPath
  const text = yield* (yield* Files).readIfThere(path)
  if (text === undefined) return undefined
  return yield* Schema.decodeUnknownEffect(Text)(text).pipe(
    Effect.mapError(({ message }) => new Unavailable({ needs: path, says: `it says what mstack installed, and it cannot be read: ${message}` }))
  )
})

/** The projects of a computer are stopped together, and each one writes here. Other processes are held by `alone`. */
const oneByOne = Semaphore.makeUnsafe(1)

/** Before what it says is written, so that what stops in the middle can be taken out. */
export const changeReceipt = Effect.fnUntraced(function*(change: (receipt: Receipt) => Receipt) {
  const next = change((yield* readReceipt) ?? noReceipt)
  yield* (yield* Files).write(yield* receiptPath, `${JSON.stringify(next, null, 2)}\n`)
  return next
}, oneByOne.withPermits(1))

/** The folders that are about to be made for something in `folder`. */
export const noteFolders = Effect.fnUntraced(function*(folder: string) {
  const missing = yield* foldersMissing(folder)
  if (missing.length > 0) yield* changeReceipt((receipt) => ({ ...receipt, folders: [...new Set([...receipt.folders, ...missing])] }))
})
