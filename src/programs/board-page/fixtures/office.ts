import { Effect, Layer } from "effect"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Place } from "../../../core/program/place.ts"
import { printYaml } from "../../../core/schema/codec.ts"
import { Address } from "../../../core/schema/address.ts"
import { BatchId, Commit, ItemId, Positive, Time, TreeKey } from "../../../core/schema/ids.ts"
import type { Stage } from "../../../core/schema/stages.ts"
import { Stages } from "../../../core/services/stages.ts"
import type { ChangeNow } from "../../../core/services/stages.ts"
import { Store } from "../../../core/services/store.ts"
import { layerAskFrom } from "../../../notifier/ask.ts"
import { layerSystem } from "../../../platform/layer.ts"
import inbox from "../../inbox.ts"
import { changeRow, decisionFile, desk, itemFile, noticeFile, requestFile } from "../../owner-side/fixtures/desk.ts"
import { duty, session, spent } from "../../owner-side/fixtures/waits.ts"
import progress from "../../progress.ts"
import record from "../../record.ts"
import status from "../../status.ts"

// A team in the middle of its work, with the real programs over one state. The stages are as the test says.

const commit = Commit.make("b".repeat(40))
export const at = Time.make("2026-12-23T10:30:00.000Z")

export const inStage = (name: string, stage: Stage, owes: string | null, item: string | null = null): ChangeNow => ({
  stage,
  since: at,
  owes: owes === null ? null : Address.make(owes),
  round: 2,
  scope: "whole" as ChangeNow["scope"],
  passed: undefined,
  facts: {
    change: changeRow(name, { item: item === null ? null : ItemId.make(item) }),
    level: "pilot",
    hasQuick: true,
    submissions: [],
    last: undefined,
    quick: "none",
    full: "none",
    attempts: [],
    reviews: [],
    directions: [],
    approvals: [],
    batches: []
  }
})

const asked = { status, progress, inbox, record }

/** Runs with the real programs to ask, over the state of the test. Without one, it is not in this build. */
export const asking = <A, E, R>(effect: Effect.Effect<A, E, R>, missing?: keyof typeof asked) =>
  Effect.gen(function*() {
    const context = yield* Effect.context<never>()
    const layer = Layer.succeedContext(context)
    const ask = layerAskFrom((path) => {
      const name = path.replace("programs/", "") as keyof typeof asked
      return name in asked && name !== missing ? Promise.resolve({ default: { ...asked[name], layer } }) : undefined
    })
    return yield* effect.pipe(Effect.provide(Layer.provide(ask, layer as Layer.Layer<Place>)))
  })

export const office = (files: Readonly<Record<string, string>> = {}, open: ReadonlyArray<ChangeNow> = []) => {
  const no = () => Effect.die("nobody asks for it here")
  const inFolder = Layer.effect(Place, Effect.gen(function*() {
    const root = yield* Effect.acquireRelease(
      Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "mstack board ")))),
      (folder) => Effect.sync(() => rmSync(folder, { recursive: true, force: true }))
    )
    return Place.of({ ...yield* Place, mstackHome: join(root, ".mstack") })
  }))
  return Layer.mergeAll(inFolder, Layer.succeed(Stages, { open: Effect.succeed(open), of: no, announce: no, ctoOf: no })).pipe(
    Layer.provideMerge(Layer.merge(desk(files), layerSystem))
  )
}
/** A change that is open, or that was merged at an hour. */
export const changeFile = (name: string, item: string | null, mergedAt?: string) =>
  `---\n${
    printYaml({
      format: "2.0",
      rev: 1,
      name,
      item,
      line: "web",
      kind: item === null ? "document" : "feature",
      replaces: null,
      goal: "La fecha",
      left_out: "Nada",
      proof: "Una prueba",
      touches: "unknown",
      after: [],
      architecture: null,
      no_architecture: null,
      opened: { at: "2026-12-20T10:00:00.000Z", by: "line-cto/web", base: commit },
      outcome: mergedAt === undefined ? "open" : "merged",
      merged: mergedAt === undefined ? null : { at: mergedAt, commit, reviewed_commit: commit, rounds: 1, batch: null },
      abandoned: null
    })
  }---\n\n## Reports\n\n## Reviews\n`

export const request = "2026-12-20-fechas"

export const files = {
  [`requests/${request}.md`]: requestFile({ state: "taken", items: ["WEB-1", "WEB-2"] }, "x", "Facturas con fecha de vencimiento"),
  "requests/2026-12-22-pagos.md": requestFile({}, "Quiero cobrar con tarjeta.", "Cobrar con tarjeta"),
  "backlog/WEB-1.md": itemFile("WEB-1", { request, state: "done" }, "Guardar la fecha en cada factura"),
  "backlog/WEB-2.md": itemFile("WEB-2", { request }, "Mostrar la fecha de vencimiento en la lista"),
  "backlog/WEB-3.md": itemFile("WEB-3", { request: "upkeep", after: ["WEB-2"] }, "Avisar antes de que venza una factura"),
  "backlog/WEB-4.md": itemFile("WEB-4", { request: "upkeep", priority: 2 }, "Ordenar la lista por cliente"),
  "backlog/WEB-5.md": itemFile("WEB-5", { request: "upkeep", state: "blocked", blocked_by: "la clave del banco" }, "Conectar la cuenta del banco"),
  "backlog/WEB-6.md": itemFile("WEB-6", { request: "upkeep" }, "Página de precios"),
  "backlog/WEB-8.md": itemFile("WEB-8", { request: "upkeep" }, "Exportar a una hoja de cálculo"),
  "changes/dates.md": changeFile("dates", "WEB-2"),
  "changes/ready.md": changeFile("ready", "WEB-8"),
  "changes/stuck.md": changeFile("stuck", null),
  "changes/kept.md": changeFile("kept", "WEB-1", "2026-12-22T18:00:00.000Z"),
  "changes/older.md": changeFile("older", "WEB-1", "2026-12-10T18:00:00.000Z"),
  "decisions/2026-12-21-precio.md": decisionFile({ blocks: ["WEB-6"] }),
  "notices/2026-12-21-etapa.md": noticeFile("milestone", "Ya se puede facturar", { evidence: ["Una factura salió con su fecha"] }),
  "notices/2026-12-22-caida.md": noticeFile("stopped", "El equipo se detuvo una hora")
}

export const changes = [
  inStage("dates", "checking", null, "WEB-2"),
  inStage("ready", "queued", null, "WEB-8"),
  inStage("stuck", "writing", "writer/stuck")
]

/** The rows of the store that go with them. */
export const atWork = Effect.gen(function*() {
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      for (const { facts: { change } } of changes) yield* tx.insert("change", change)
      yield* tx.insert("check_result", {
        tree_key: TreeKey.make("c".repeat(64)),
        suite: "quick",
        attempt: Positive.make(1),
        asked_by: "writer/dates" as never,
        state: "running",
        exit_code: null,
        log_path: null,
        seconds: null,
        started_at: at,
        ended_at: null
      })
      yield* tx.insert("batch", { id: BatchId.make("b-0001"), base_commit: commit, tip_commit: null, tip_tree: null, state: "one_by_one", at })
      yield* tx.insert("batch_member", {
        batch: BatchId.make("b-0001"),
        position: Positive.make(1),
        change: changeRow("ready").name,
        submission: Positive.make(1),
        link_commit: null,
        result: "waiting"
      })
    })
  )
  yield* duty("write", "dates", "writer/dates", { waits_for: "account" })
  yield* duty("write", "stuck", "writer/stuck", { passed_to: Address.make("line-cto/web") })
  yield* session("writer/dates", "main")
  yield* session("general-cto", "main", { state: "busy" })
  yield* session("writer/stuck", "main", { state: "waiting" })
  yield* spent("main", { resets_at: Time.make("2026-12-23T17:00:00.000Z") })
})
