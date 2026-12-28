import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { join } from "node:path"
import { arrive } from "../../bus/inbox.ts"
import { labelsOf, postOfRow } from "../../bus/wire.ts"
import { layerUnused, world } from "../../dsh/supervisor/fixtures/world.ts"
import { recover } from "../../dsh/supervisor/recover.ts"
import { layer as layerFiles } from "../../platform/files.ts"
import { database } from "../../platform/sqlite.ts"
import { layerDuties } from "../duties/index.ts"
import { changeFile, uuid } from "../guidance/fixtures/facturas.ts"
import { Address } from "../schema/address.ts"
import { sha256 } from "../schema/hash.ts"
import { Duties } from "../services/duties.ts"
import { Files } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { layerStages } from "../stages/index.ts"
import { newRoot, storeIn } from "./fixtures/project.ts"
import { stateFolder } from "./index.ts"
import { projectVersions } from "./versions.ts"

const at = "2026-12-23T10:00:00.000Z"
const hash = sha256("old")
const cursor = { generation: "board", position: 0 }
const posted = (number: number, kind: string, from: string) => ({
  id: String(number), text: "old", channel: "change/dates",
  labels: { id: uuid(number), from, to: "line-cto/web", kind, subject: "dates", wakes: "yes" }
})
const pathOf = (root: string) => join(stateFolder(join(root, "project")), "state.db")
const project = Effect.gen(function*() {
  const root = yield* newRoot
  yield* (yield* Files).makeFolder(stateFolder(join(root, "project")), 0o700)
  return root
})

/** Deliberately leave the body file missing. Even inspecting it would mean we tried to deliver the old message. */
const leave = Effect.fnUntraced(function*(box: "inbox" | "outbox", number: number, kind: string, address: string) {
  const sql = yield* SqlClient.SqlClient
  if (box === "inbox") {
    yield* sql`insert into inbox values
      (${uuid(number)}, ${address}, ${kind}, 'dates', 'reviewer/dates', null, 'yes', 'waiting', null, 0, 'old', ${hash}, ${at})`
  } else {
    yield* sql`insert into outbox values
      (${uuid(number)}, 'change/dates', ${address}, 'line-cto/web', null, ${kind}, 'dates', null, 'yes', 'old', ${hash}, null, null)`
  }
})

it.live("skips change.rethink in a 2.0.3 store and still owes the stopped review to the change's CTO", () =>
  Effect.gen(function*() {
    const root = yield* project
    const path = pathOf(root)
    const old = database({ path, migrations: projectVersions.slice(0, 1) })
    yield* Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* leave("outbox", 1, "change.rethink", "reviewer/dates")
      yield* leave("inbox", 1, "change.rethink", "line-cto/web")
      yield* sql`insert into bus_cursor values ('board', 0)`
      yield* sql`insert into event values (1, ${at}, 'reviewer/dates', 'change.rethink', 'dates', ${JSON.stringify({ message: uuid(1) })})`
      yield* sql`insert into change values ('dates', null, 'web', 'fix', 'writer/dates', 'abcdef01', null, 0, 'open', '[]', ${at}, null)`
      for (const round of [1, 2]) {
        const commit = "abcdef0" + round
        yield* sql`insert into submission values ('dates', ${round}, ${commit}, ${commit}, null, null, null, 'old', ${hash}, ${at})`
        yield* sql`insert into review values
          (${uuid(10 + round)}, 'change', 'dates', ${round}, null, null, null, ${round}, 'full', ${uuid(20 + round)}, 'failed', 'old', ${hash}, ${at})`
      }
    }).pipe(Effect.provide(old))

    const fixture = world({ opens: true, records: { files: changeFile("dates", { item: null }) } })
    const team = Layer.mergeAll(layerUnused, fixture.layer, storeIn(root))
    yield* Effect.gen(function*() {
      const store = yield* Store
      yield* recover
      const message = posted(1, "change.rethink", "reviewer/dates")
      yield* arrive(store, { events: [{ position: 1, isTask: false, message }], end: 1 }, cursor)
      expect(yield* store.row("bus_cursor", {})).toEqual({ ...cursor, position: 1 })
      for (const box of ["inbox", "outbox", "event"] as const) {
        expect(yield* store.row(box, {})).toBeUndefined()
        expect(yield* store.rows(box)).toEqual([])
      }
      expect(yield* store.rows("flag")).toEqual([])
      const duties = yield* Duties
      const stopped = (yield* duties.now).filter(({ subject }) => subject === "dates")
      expect(stopped).toMatchObject([{ kind: "resolve-review", address: "line-cto/web", waits_for: null }])
      expect(yield* duties.message(stopped[0]!)).toMatchObject({ kind: "duty", to: "line-cto/web", subject: "dates" })
    }).pipe(Effect.provide(layerDuties.pipe(Layer.provideMerge(layerStages), Layer.provideMerge(team))))

    yield* Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      for (const table of ["inbox", "outbox", "event"]) {
        expect(yield* sql`select kind from ${sql(table)}`).toEqual([{ kind: "change.rethink" }])
      }
    }).pipe(Effect.provide(database({ path, migrations: projectVersions })))
  }).pipe(Effect.provide(layerFiles)))

it.live("flags an unknown kind once per mailbox across restarts and delivers the next message", () =>
  Effect.gen(function*() {
    const root = yield* project
    const path = pathOf(root)
    const db = database({ path, migrations: projectVersions })
    yield* Effect.gen(function*() {
      yield* leave("inbox", 1, "future.note", "documenter")
      yield* leave("inbox", 2, "future.note", "documenter")
      for (const [index, kind] of ["piece.ready", "architecture.ready", "architecture.asked", "change.approve", "change.rethink"].entries()) {
        yield* leave("inbox", 10 + index, kind, "documenter")
        yield* leave("outbox", 10 + index, kind, "reviewer/dates")
      }
    }).pipe(Effect.provide(db))
    const fixture = world({ opens: true })
    const team = Layer.mergeAll(layerUnused, fixture.layer, storeIn(root))
    const flags = Effect.gen(function*() {
      const store = yield* Store
      yield* recover
      const rows = yield* store.rows("flag", {}, { order: ["at", "id"] })
      for (const row of rows) expect(row.state).toBe("open")
      const sent = yield* store.rows("outbox", { kind: "flag" })
      expect(sent).toHaveLength(rows.length)
      for (const row of sent) expect(row).toMatchObject({ from_address: "supervisor", address: "general-cto" })
      return yield* Effect.forEach(rows, ({ text_path, text_sha256 }) => store.readText({ path: text_path, sha256: text_sha256 }))
    })
    const first = yield* flags.pipe(Effect.provide(team))
    expect(first).toEqual([expect.stringMatching(/inbox.*documenter.*2 .*future\.note/)])
    yield* Effect.gen(function*() {
      yield* leave("inbox", 3, "future.note", "documenter")
      yield* leave("inbox", 4, "future.note", "general-cto")
      yield* leave("inbox", 5, "future.other", "documenter")
      yield* leave("outbox", 6, "future.note", "documenter")
    }).pipe(Effect.provide(db))
    yield* Effect.gen(function*() {
      const all = yield* flags
      expect(all).toHaveLength(4)
      expect(all).toEqual(expect.arrayContaining([
        ...first, expect.stringMatching(/inbox.*general-cto.*1 .*future\.note/),
        expect.stringMatching(/inbox.*documenter.*1 .*future\.other/), expect.stringMatching(/outbox.*documenter.*1 .*future\.note/)
      ]))
      expect(yield* flags).toEqual(all)
      const store = yield* Store
      const message = yield* store.transaction((tx) => tx.send({
        kind: "reply", subject: "dates", from: Address.make("general-cto"), to: Address.make("documenter"), body: { text: "Dates are in UTC" }
      }))
      const row = (yield* store.row("outbox", { message }))!
      const post = postOfRow(row, "Dates are in UTC")
      const skipped = posted(6, "future.note", "documenter")
      const active = { id: "7", channel: post.channel, text: post.text, labels: labelsOf(post) }
      yield* store.transaction((tx) => tx.insert("bus_cursor", cursor))
      const events = [skipped, active].map((message, index) => ({ message, position: 6 + index, isTask: false }))
      yield* arrive(store, { events, end: 7 }, cursor)
      expect(yield* store.rows("inbox")).toMatchObject([{ message, state: "waiting", kind: "reply" }])
      expect(yield* store.rows("flag")).toHaveLength(4)
      expect(yield* store.unknownMessages).toContainEqual({ mailbox: "inbox", address: "documenter", kind: "future.note", count: 3 })
      // A real id with different labels or text is still a foreign post.
      const forged = [{ ...skipped, text: "changed" }, { ...skipped, labels: { ...skipped.labels, to: "controller" } }]
      yield* arrive(store, {
        events: forged.map((message, index) => ({ message, position: 8 + index, isTask: false })), end: 9
      }, { ...cursor, position: 7 })
      expect(yield* store.rows("flag")).toHaveLength(6)
      expect(yield* store.rows("inbox")).toMatchObject([{ message }])
    }).pipe(Effect.provide(team))
  }).pipe(Effect.provide(layerFiles)))
