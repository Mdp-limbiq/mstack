import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { Address } from "../schema/address.ts"
import { sha256 } from "../schema/hash.ts"
import { ChangeName, Commit, Line, Slug, TreeKey, Uuid } from "../schema/ids.ts"
import type { Suite } from "../schema/ids.ts"
import { Stages } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import { pass } from "../../../test/support/clock.ts"
import { layerTeam } from "./fixtures/team.ts"

const change = ChangeName.make("invoice-dates")
const commit = Commit.make("a".repeat(40))
const keys = { quick: TreeKey.make(sha256("quick")), full: TreeKey.make(sha256("full")) }

// A duty takes for lost a message from before it held, so a stage cannot begin later than what announced it.
it.effect("a stage began with what brought the change to it, and what comes while it lasts does not move that", () =>
  Effect.gen(function*() {
    const store = yield* Store
    const stages = yield* Stages
    const check = (suite: Suite) =>
      store.transaction((tx) =>
        Effect.as(
          tx.insert("check_result", {
            tree_key: keys[suite],
            suite,
            attempt: 1,
            asked_by: Slug.make("supervisor"),
            state: "passed",
            exit_code: 0,
            log_path: "/a/log",
            seconds: 1,
            started_at: tx.at,
            ended_at: tx.at
          }),
          tx.at
        ))
    const now = Effect.map(stages.of(change), ({ since, stage }) => [stage, since])

    const opened = yield* store.transaction((tx) =>
      Effect.as(
        tx.insert("change", {
          name: change,
          item: null,
          line: Line.make("web"),
          kind: "fix",
          writer: Address.make(`writer/${change}`),
          opened_base: commit,
          into: null,
          swarm: false,
          state: "open",
          touches: "unknown",
          opened_at: tx.at,
          ended_at: null
        }),
        tx.at
      ))
    expect(yield* now).toEqual(["writing", opened])

    yield* pass("1 minute")
    const submitted = yield* store.transaction((tx) =>
      Effect.as(
        tx.insert("submission", {
          change,
          number: 1,
          commit,
          tree: commit,
          quick_key: keys.quick,
          full_key: keys.full,
          conflict: null,
          report_path: "/a/report",
          report_sha256: sha256("a report"),
          at: tx.at
        }),
        tx.at
      ))
    expect(yield* now).toEqual(["checking", submitted])

    yield* pass("1 minute")
    const quick = yield* check("quick")
    expect(yield* now).toEqual(["reviewing", quick])

    // Its reviewer begins, and the full checks end beside it
    yield* pass("1 minute")
    yield* store.transaction((tx) =>
      tx.insert("review", {
        id: Uuid.make(randomUUID()),
        subject_kind: "change",
        subject: Slug.make(change),
        submission: 1,
        architecture_rev: null,
        mode: null,
        point: null,
        round: 1,
        scope: "full",
        session: Uuid.make(randomUUID()),
        state: "running",
        text_path: null,
        text_sha256: null,
        at: tx.at
      }))
    expect(yield* now).toEqual(["reviewing", quick])
    yield* pass("1 minute")
    yield* check("full")
    expect(yield* now).toEqual(["reviewing", quick])

    yield* pass("1 minute")
    const passed = yield* store.transaction((tx) => Effect.as(tx.update("review", {}, { state: "passed", at: tx.at }), tx.at))
    expect(yield* now).toEqual(["approving", passed])

    yield* pass("1 minute")
    const approved = yield* store.transaction((tx) =>
      Effect.as(tx.insert("approval", { change, commit, by: Address.make("general-cto"), at: tx.at }), tx.at))
    expect(yield* now).toEqual(["queued", approved])

    yield* pass("1 minute")
    const merged = yield* store.transaction((tx) => Effect.as(tx.update("change", { name: change }, { state: "merged", ended_at: tx.at }), tx.at))
    expect(yield* now).toEqual(["merged", merged])
  }).pipe(Effect.provide(layerTeam())))
