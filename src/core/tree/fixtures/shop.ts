import { Context, Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { defaultMstackYaml, makeWorld, recordsBranch } from "../../../../test/support/world.ts"
import type { World, WorldOptions } from "../../../../test/support/world.ts"
import { ownerText } from "../../../owner-text/index.ts"
import { layerSystem } from "../../../platform/layer.ts"
import { Place } from "../../program/place.ts"
import { Address } from "../../schema/address.ts"
import { printYaml } from "../../schema/codec.ts"
import { ChangeName, Commit, ItemId, Line, Slug, Time, Uuid } from "../../schema/ids.ts"
import type { Level } from "../../schema/ids.ts"
import { MstackYaml } from "../../schema/records/mstack-yaml.ts"
import type { ReviewText } from "../../schema/records/review.ts"
import type { ReviewRow } from "../../schema/tables/index.ts"
import { Git } from "../../services/platform.ts"
import { Records } from "../../services/records.ts"
import { Store } from "../../services/store.ts"
import { Tree } from "../../services/tree.ts"
import { layerRecords } from "../../records/index.ts"
import { layerStages } from "../../stages/index.ts"
import layerCallLog from "../../state/call-log.ts"
import { layerMachineStore, layerStore } from "../../state/index.ts"
import { layerWorkspaces } from "../../workspaces/index.ts"
import { layerChecks } from "../checks.ts"
import { layerTree } from "../tree.ts"
import { layerAdmission, openSandbox } from "./host.ts"

// A project with its real repository, its store, its records, its checks and its queue. Only the places of the computer, and
// what dsh gives, are stand-ins.

export class Shop extends Context.Service<Shop, World>()("test/Shop") {}

export interface ShopOptions extends WorldOptions {
  readonly level?: Level
  readonly lines?: ReadonlyArray<string>
  /** More of the records, by path. */
  readonly recordFiles?: Readonly<Record<string, string>>
  /** With no `quick` in mstack.yaml. */
  readonly noQuick?: boolean
}

export const at = (text: string) => Time.make(text)
const opened = at("2026-12-20T10:00:00.000Z")

const project = { name: "Facturas", goal: "Que un estudio facture.", reality_test: "Tres estudios la usan." }

const place = Layer.effect(Place, Effect.map(Shop, (one) => {
  const its = { name: "facturas", path: one.project, host: null, controller: undefined }
  return {
    project: Effect.succeed(its),
    projects: Effect.succeed([its]),
    controller: Effect.succeed(undefined),
    folder: one.project,
    mstackHome: one.mstackHome,
    env: one.env
  }
}))

/** All that `check` and `merge` use, over the project of a `Place`. */
export const layerQueueOf = Layer.mergeAll(layerWorkspaces.pipe(Layer.provide(openSandbox)), ownerText("es")).pipe(
  Layer.provideMerge(layerChecks),
  Layer.provideMerge(Layer.mergeAll(layerStages, layerAdmission)),
  Layer.provideMerge(layerTree),
  Layer.provideMerge(Layer.mergeAll(layerStore, layerMachineStore, layerRecords, layerCallLog))
)

export const layerShop = (options: ShopOptions = {}) => {
  const checks = { ...defaultMstackYaml.checks, ...options.mstackYaml?.checks }
  const { quick: _, ...noQuick } = checks
  const mstackYaml: Partial<typeof MstackYaml.Encoded> = { ...options.mstackYaml, checks: options.noQuick ? noQuick as typeof checks : checks }
  const files = {
    "project.yaml": printYaml({
      format: "2.0",
      rev: 1,
      ...project,
      level: options.level ?? "pilot",
      owner_language: "es",
      lines: options.lines ?? ["web"],
      roles: {
        "general-cto": { model: "model-a", effort: "high", pool: "main" },
        writer: { model: "model-a", effort: "high", pool: "main" },
        reviewer: { model: "model-b", effort: "high", pool: "main" }
      },
      limits: { open_changes: "none" },
      retention_days: 90
    }),
    ...options.recordFiles
  }
  const world = Layer.effect(Shop, makeWorld({ ...options, mstackYaml, records: { ...files, ...options.records } }))
  return layerQueueOf.pipe(
    Layer.provideMerge(place),
    Layer.provideMerge(world),
    Layer.provideMerge(layerSystem)
  )
}

/** The record of a change, and of its item, as `open` leaves them. */
export const recordsOf = (
  name: string,
  { after = [], item = "WEB-001", itemAfter = [], line = "web" }: {
    readonly item?: string
    readonly after?: ReadonlyArray<string>
    readonly itemAfter?: ReadonlyArray<string>
    readonly line?: string
  } = {}
) => ({
  [`changes/${name}.md`]: `---\n${
    printYaml({
      format: "2.0",
      rev: 1,
      name,
      item,
      line,
      kind: "fix",
      replaces: null,
      goal: `Que ${name} funcione`,
      left_out: "Nada",
      proof: "Una prueba",
      touches: ["src/"],
      after,
      architecture: null,
      no_architecture: null,
      opened: { at: opened, by: "general-cto", base: "1".repeat(40) },
      outcome: "open"
    })
  }---\n\n## Reports\n\n## Reviews\n`,
  [`backlog/${item}.md`]: itemRecord(item, { after: itemAfter, line })
})

/** In the active milestone, if it does not say another thing. */
export const itemRecord = (
  id: string,
  { after = [], line = "web", milestone = "m1" }: { readonly after?: ReadonlyArray<string>; readonly line?: string; readonly milestone?: string | null } = {}
) =>
  `---\n${
    printYaml({
      format: "2.0",
      rev: 1,
      id,
      line,
      milestone,
      priority: 10,
      state: "open",
      request: "upkeep",
      after,
      blocked_by: null,
      serves: "Que se pueda facturar",
      opens: "cto"
    })
  }---\n# ${id}\n`

const verdict: ReviewText = { answers: [{ row: Slug.make("use-it"), ran: "the program, on both sides" }], findings: [], backlog: [] }

export interface Given {
  readonly item?: string | null
  readonly line?: string
  readonly writer?: string
  readonly submit?: boolean
  readonly review?: ReviewRow["state"] | "none"
  readonly reviewer?: Uuid
  /** When its CTO approved it. */
  readonly approved?: string
}

/** A change as it is after `submit`, with one commit and its review. */
export const submitted = Effect.fnUntraced(function*(name: string, contents: Readonly<Record<string, string | null>>, given: Given = {}) {
  const shop = yield* Shop
  const git = yield* Git
  const tree = yield* Tree
  const store = yield* Store
  const commit = Commit.make(yield* shop.change(name, contents))
  const change = ChangeName.make(name)
  const { checks } = yield* readYaml
  const quick_key = checks.quick === undefined ? null : yield* tree.key(commit, "quick")
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      yield* tx.insert("change", {
        name: change,
        item: given.item === null ? null : ItemId.make(given.item ?? "WEB-001"),
        line: Line.make(given.line ?? "web"),
        kind: "fix",
        writer: Address.make(given.writer ?? `writer/${name}`),
        opened_base: Commit.make(shop.base),
        into: null,
        swarm: false,
        state: "open",
        touches: ["src/"],
        opened_at: opened,
        ended_at: null
      })
    })
  )
  if (given.submit === false) return { change, commit }
  const [reported, read] = [yield* store.keepText("The case that failed passes"), yield* store.keepText(printYaml(verdict))]
  const isVerdict = given.review === undefined || given.review === "passed" || given.review === "failed"
  const treeId = Commit.make(yield* git.treeOf(shop.project, commit))
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      yield* tx.insert("submission", {
        change,
        number: 1,
        commit,
        tree: treeId,
        quick_key,
        full_key: null,
        conflict: null,
        report_path: reported.path,
        report_sha256: reported.sha256,
        at: opened
      })
      if (given.review !== "none") {
        yield* tx.insert("review", {
          id: Uuid.make(randomUUID()),
          subject_kind: "change",
          subject: change as never,
          submission: 1,
          architecture_rev: null,
          mode: null,
          point: null,
          round: 1,
          scope: "full",
          session: given.reviewer ?? Uuid.make(randomUUID()),
          state: given.review ?? "passed",
          text_path: isVerdict ? read.path : null,
          text_sha256: isVerdict ? read.sha256 : null,
          at: opened
        })
      }
      if (given.approved !== undefined) {
        yield* tx.insert("approval", { change, commit, by: Address.make("general-cto"), at: at(given.approved) })
      }
    })
  )
  return { change, commit }
})

const readYaml = Effect.flatMap(Records, (records) => records.mstackYaml())

/** The records as they are, by path, and how many times they were written. */
export const recordFiles = Effect.gen(function*() {
  const { project } = yield* Shop
  const git = yield* Git
  const paths = yield* git.listFiles(project, recordsBranch)
  const texts = yield* Effect.forEach(paths, (path) => Effect.map(git.readFile(project, recordsBranch, path), (text) => [path, text!] as const))
  const commits = (yield* git.run(project, ["rev-list", "--count", recordsBranch])).trim()
  return { files: new Map(texts), writes: Number(commits) - 1 }
})

/** The files of the base of now. */
export const inBase = (path: string) => Effect.flatMap(Shop, (shop) => Effect.flatMap(Git, (git) => git.readFile(shop.project, "main", path)))
