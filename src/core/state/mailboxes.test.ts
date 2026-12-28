import { expect, it } from "@effect/vitest"
import { Effect, Latch, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { Client } from "../../bus/client.ts"
import { arrive } from "../../bus/inbox.ts"
import { postRows } from "../../bus/outbox.ts"
import { Message } from "../../bus/wire.ts"
import { layerUnused, world } from "../../dsh/supervisor/fixtures/world.ts"
import { giveAll } from "../../dsh/supervisor/give.ts"
import { layer as layerFiles } from "../../platform/files.ts"
import { database, migrate, statements } from "../../platform/sqlite.ts"
import { layerDuties } from "../duties/index.ts"
import { itemFile, requestFile } from "../guidance/fixtures/facturas.ts"
import { readMessageBody } from "../schema/message-text.ts"
import { Records } from "../services/records.ts"
import { sha256 } from "../schema/hash.ts"
import { Uuid } from "../schema/ids.ts"
import { projectTables } from "../schema/tables/index.ts"
import { Files } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import { newRoot, storeIn } from "./fixtures/project.ts"
import { stateFolder } from "./index.ts"
import { rowsOf } from "./rows.ts"
import { projectVersions } from "./versions.ts"

const released: Array<string> = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/project-store-2.0.3.json"), "utf8"))
const kinds = released.find((one) => one.startsWith("create table inbox "))!.match(/kind in \(([^)]+)\)/)![1]!.replaceAll("'", "").split(", ")
const start = projectVersions.slice(0, 1)
const step = projectVersions[1]!
const at = "2026-12-23T10:00:00.000Z"
const hash = "e".repeat(64)
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`

/** Gaps in both tables, and ties in arrival time, make a change of rowid visible. */
const fill = (db: DatabaseSync) => {
  const outbox = db.prepare(`insert into outbox (rowid, message, channel, from_address, address, copy_to, kind, subject, reply_to,
    wakes, body_path, body_sha256, posted_at, bus_id) values (?, ?, 'project', 'general-cto', 'documenter', ?, ?, 'dates', ?, ?, ?, ?, ?, ?)`)
  const inbox = db.prepare(`insert into inbox (rowid, message, address, kind, subject, from_address, reply_to, wakes, state,
    given_to, attempts, body_path, body_sha256, at) values (?, ?, ?, ?, 'dates', 'general-cto', ?, ?, ?, ?, ?, ?, ?, ?)`)
  db.exec("begin")
  for (const [index, kind] of kinds.entries()) {
    for (const [i, state] of ["waiting", "given", "done", "dropped"].entries()) {
      const n = 10 * (index + 1) + i
      const wakes = ["yes", "no", "stops", "enters"][i]!
      const reply = i % 2 === 0 ? null : id(1)
      const copy = i < 2 ? null : "infrastructure-cto"
      outbox.run(n, id(n), copy, kind, reply, wakes, `body/${n}`, hash, at, String(n))
      outbox.run(n + 1000, id(n + 1000), copy, kind, reply, wakes, `body/${n + 1000}`, hash, null, null)
      inbox.run(n, id(n), "documenter", kind, reply, wakes, state, i === 0 ? null : id(2), i + 1, `body/${n}`, hash, at)
      if (copy !== null) inbox.run(n + 1000, id(n), copy, kind, reply, "no", state, id(3), i, `body/${n}`, hash, at)
    }
  }
  db.exec("insert into bus_cursor values ('board', 918); commit")
}

const newPath = Effect.gen(function*() {
  return join(yield* (yield* Files).temporaryFolder("mail-"), "state.db")
})
const fresh = (migrations = projectVersions) =>
  Layer.unwrap(Effect.map(newPath, (path) => database({ path, migrations }))).pipe(Layer.provide(layerFiles))

const oldFile = Effect.gen(function*() {
  const path = yield* newPath
  const db = new DatabaseSync(path)
  try {
    for (const one of released) db.exec(one)
    db.exec("pragma user_version = 1")
    fill(db)
  } finally {
    db.close()
  }
  return path
})

const snapshot = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  return {
    schema: yield* sql`select type, name, tbl_name, sql from sqlite_schema order by name`,
    version: yield* sql`pragma user_version`,
    inbox: yield* sql`select rowid, * from inbox order by rowid`,
    outbox: yield* sql`select rowid, * from outbox order by rowid`,
    cursor: yield* sql`select rowid, * from bus_cursor`
  }
})

const read = (path: string, migrations = projectVersions) => snapshot.pipe(Effect.provide(database({ path, migrations })))

it.live("start alone gives exactly the 39 statements of 2.0.3", () =>
  Effect.gen(function*() {
    expect(released).toHaveLength(39)
    const schema = Effect.flatMap(SqlClient.SqlClient, (sql) => sql`select type, name, tbl_name, sql from sqlite_schema order by rowid`)
    const from = (migrations: typeof projectVersions) => Effect.provide(schema, fresh(migrations))
    expect(yield* from(start)).toEqual(yield* from([{ name: "2.0.3", up: statements(released) }]))
  }))

it.live("keeps every 2.0.3 message, rowid and cursor and ends at the schema of a new project", () =>
  Effect.gen(function*() {
    const path = yield* oldFile
    const before = yield* read(path, start)
    const empty = yield* read(yield* newPath)
    expect(kinds).toHaveLength(43)
    expect(before.inbox).toHaveLength(kinds.length * 6)
    expect(before.outbox).toHaveLength(kinds.length * 8)
    yield* Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      expect(yield* snapshot).toEqual({ ...before, schema: empty.schema, version: [{ user_version: projectVersions.length }] })
      expect(yield* sql`pragma integrity_check`).toEqual([{ integrity_check: "ok" }])
      expect(yield* sql`pragma foreign_key_check`).toEqual([])
      expect(yield* sql`pragma foreign_keys`).toEqual([{ foreign_keys: 1 }])
      const { reads } = rowsOf(sql, projectTables, path)
      for (const name of ["inbox", "outbox"] as const) {
        const all = yield* reads.rows(name, {}, { order: ["rowid"] })
        expect(all).toEqual(before[name].filter((row) =>
          row.kind !== "piece.ready" && row.kind !== "change.rethink" && row.kind !== "change.approve" && row.kind !== "architecture.asked" && row.kind !== "architecture.ready"
        ).map(({ rowid, ...row }) => row))
      }
    }).pipe(Effect.provide(database({ path, migrations: projectVersions })))
  }).pipe(Effect.provide(layerFiles)))

it.live("neither reopening nor repeating the step changes the schema or writes any row", () =>
  Effect.gen(function*() {
    const path = yield* oldFile
    const migrated = yield* read(path)
    yield* Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      expect(yield* snapshot).toEqual(migrated)
      const schema = yield* sql`pragma schema_version`
      yield* step.up
      expect(yield* sql`pragma schema_version`).toEqual(schema)
      expect(yield* sql`select total_changes() as written`).toEqual([{ written: 0 }])
      expect(yield* snapshot).toEqual(migrated)
    }).pipe(Effect.provide(database({ path, migrations: projectVersions })))
  }).pipe(Effect.provide(layerFiles)))

it.live("a cut after rebuilding rolls both mailboxes and the version back together, then opening succeeds", () =>
  Effect.gen(function*() {
    const path = yield* oldFile
    const before = yield* read(path, start)
    const cut = { name: step.name, up: Effect.andThen(step.up, statements(["select * from missing_table"])) }
    expect(yield* Effect.flip(read(path, [...start, cut]))).toMatchObject({ _tag: "SqlError" })
    expect(yield* read(path, start)).toEqual(before)
    expect(before.version).toEqual([{ user_version: 1 }])
    const empty = yield* read(yield* newPath)
    expect(yield* read(path)).toEqual({ ...before, schema: empty.schema, version: empty.version })
  }).pipe(Effect.provide(layerFiles)))

it.live("two connections opening the same old file run the step once and both see all the rows", () =>
  Effect.gen(function*() {
    const path = yield* oldFile
    const before = yield* read(path, start)
    const empty = yield* read(yield* newPath)
    let runs = 0
    const counted = { name: step.name, up: Effect.andThen(Effect.sync(() => runs++), step.up) }
    // Make both read version 1 before either takes BEGIN IMMEDIATE. Only the check inside can prevent a second run.
    const ready = yield* Latch.make()
    let opening = 0
    const open = () => Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const together: typeof sql.withTransaction = (work) =>
        Effect.andThen(++opening === 2 ? ready.open : ready.await, sql.withTransaction(work))
      const joined = new Proxy(sql, { get: (target, key) => key === "withTransaction" ? together : Reflect.get(target, key) })
      yield* migrate(path, [...start, counted]).pipe(Effect.provideService(SqlClient.SqlClient, joined))
      return yield* snapshot
    }).pipe(Effect.provide(database({ path, migrations: start })))
    const both = yield* Effect.all([open(), open()], { concurrency: 2 })
    expect(opening).toBe(2)
    expect(runs).toBe(1)
    for (const one of both) expect(one).toEqual({ ...before, schema: empty.schema, version: empty.version })
  }).pipe(Effect.provide(layerFiles)))

it.live("the schema refuses unknown kinds that SQLite accepts and skips them before the limit without deleting them", () =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const { reads, writes } = rowsOf(sql, projectTables, "test")
    const unknown = "old.retired"
    const message = id(1)
    const base = {
      message, address: "general-cto", kind: "happened", subject: "dates", from_address: "supervisor", reply_to: null,
      wakes: "yes", body_path: "body", body_sha256: hash
    }
    const inbox = { ...base, state: "waiting", given_to: null, attempts: 0, at }
    const outbox = { ...base, channel: "project", copy_to: null, posted_at: null, bus_id: null }
    for (const [name, row] of [["inbox", inbox], ["outbox", outbox]] as const) {
      const old = { ...row, kind: unknown }
      expect(yield* Effect.flip(writes.insert(name, old))).toMatchObject({ _tag: "Unavailable" })
      expect(yield* sql`select * from ${sql(name)}`).toEqual([])
      yield* sql`insert into ${sql(name)} ${sql.insert(old)}`
      const active = { ...row, message: id(2) }
      yield* writes.insert(name, active)
      expect(yield* reads.row(name, {}, { order: ["message"] })).toEqual(active)
      expect(yield* reads.rows(name)).toEqual([active])
      expect(yield* sql`select * from ${sql(name)} where kind = ${unknown}`).toEqual([old])
    }
    yield* sql`insert into event values (1, ${at}, 'supervisor', ${unknown}, 'dates', '{}'),
      (2, ${at}, 'supervisor', 'piece.ready', 'dates', '{}'), (3, ${at}, 'supervisor', 'happened', 'dates', '{}')`
    expect(yield* reads.row("event", {}, { order: ["seq"] })).toMatchObject({ seq: 3 })
    expect(yield* reads.rows("event")).toMatchObject([{ seq: 3 }])
    expect(yield* sql`select count(*) as total from event`).toEqual([{ total: 3 }])
  }).pipe(Effect.provide(fresh())))

it.live("posts and delivers a message in flight and gives a waiting 2.0.3 message to its session", () =>
  Effect.gen(function*() {
    const root = yield* newRoot
    const state = stateFolder(join(root, "project"))
    yield* (yield* Files).makeFolder(state, 0o700)
    const waiting = Uuid.make(id(1))
    const sending = Uuid.make(id(2))
    const text = "Dates are in UTC."
    const digest = sha256(text)
    const body = `texts/${digest}`
    yield* Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`insert into bus_cursor values ('board', 7)`
      yield* sql`insert into unwritten_text values (${digest}, ${text})`
      yield* sql`insert into outbox values
        (${waiting}, 'project', 'documenter', 'general-cto', null, 'reply', 'dates', null, 'yes', ${body}, ${digest}, ${at}, '7'),
        (${sending}, 'project', 'documenter', 'general-cto', null, 'reply', 'dates', null, 'yes', ${body}, ${digest}, null, null)`
      yield* sql`insert into inbox values
        (${waiting}, 'general-cto', 'reply', 'dates', 'documenter', null, 'yes', 'waiting', null, 1, ${body}, ${digest}, ${at})`
    }).pipe(Effect.provide(database({ path: join(state, "state.db"), migrations: [{ name: "2.0.3", up: statements(released) }] })))

    const fixture = world({ opens: true })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const cursor = (yield* store.row("bus_cursor", {}))!
      expect(cursor).toEqual({ generation: "board", position: 7 })
      const pending = yield* store.rows("outbox", { bus_id: null })
      expect(pending).toMatchObject([{ message: sending, posted_at: null }])
      // Only the HTTP endpoint is a stand-in. The bus posts, verifies and delivers the actual wire message.
      const connection = { port: 1, token: "" }
      const board: Array<Message> = []
      const client: Client = {
        port: Effect.succeed(connection.port),
        connection: Effect.succeed(connection),
        overStarts: (work) => work,
        ask: (_, method, path, more) => Effect.sync(() => {
          expect([method, path]).toEqual(["POST", "/messages"])
          const message = Schema.decodeUnknownSync(Message)({ ...more?.body, id: "8" })
          board.push(message)
          return { status: 200, body: { message } }
        })
      }
      expect(yield* postRows(store, client, connection, pending)).toBe(1)
      expect(board).toMatchObject([{ text, labels: { id: sending } }])
      expect(yield* store.row("outbox", { message: sending })).toMatchObject({ bus_id: "8", posted_at: expect.any(String) })
      yield* arrive(store, { end: 8, events: [{ position: 8, message: board[0], isTask: false }] }, cursor)
      expect(yield* store.row("bus_cursor", {})).toEqual({ generation: "board", position: 8 })
      expect(yield* store.rows("inbox", {}, { order: ["at"] })).toMatchObject([
        { message: waiting, state: "waiting", attempts: 1 },
        { message: sending, state: "waiting", attempts: 0 }
      ])
      yield* giveAll.pipe(Effect.provideService(Store, store), Effect.provide(fixture.layer))
      const session = (yield* store.row("session", { state: "busy" }))!.id
      expect(yield* store.rows("inbox", { state: "given", given_to: session }, { order: ["at"] })).toMatchObject([
        { message: waiting, attempts: 1 }, { message: sending, attempts: 0 }
      ])
      expect([...fixture.found.get(session)!.keys()]).toEqual([waiting, sending])
    }).pipe(Effect.provide(storeIn(root)))
  }).pipe(Effect.provide(layerFiles)))

const request = "2026-12-22-dates"
const item = (over: object) => itemFile("WEB-014", "Dates", { request: "upkeep", ...over })
for (const [kind, subject, holder, files, command] of [
  ["fill", "web", "line-cto/web", item({}), "open"],
  ["plan", "m1", "general-cto", item({ state: "blocked", blocked_by: "Check the source" }), "record put backlog"],
  ["close-milestone", "m1", "general-cto", item({ state: "done" }), "record put milestones"],
  ["close-request", request, "general-cto", {
    ...item({ state: "done", request, milestone: null }), ...requestFile(request, "Dates", { state: "taken", evidence: null })
  }, "request done"],
  ["models", "project", "general-cto", {}, null]
] as const) {
  it.live(`a waiting 2.0.3 ${kind} is retired and only work still owed wakes its holder, once`, () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const state = stateFolder(join(root, "project"))
      yield* (yield* Files).makeFolder(state, 0o700)
      const path = join(state, "state.db")
      const duty = `${kind}:${subject}:${holder}`
      const old = id(3)
      yield* Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const data = JSON.stringify({ duty, role: holder.split("/")[0], waits_for: "account", seconds: 60 })
        yield* sql`insert into duty_state values (${duty}, ${hash}, ${at}, 0, 1, 'account', ${at}, null)`
        yield* sql`insert into event (at, actor, kind, subject, data) values (${at}, 'supervisor', 'duty.waited', ${duty}, ${data})`
        yield* sql`insert into inbox values
          (${old}, ${holder}, 'duty', ${subject}, 'supervisor', null, 'yes', 'waiting', null, 0, 'old', ${hash}, ${at})`
      }).pipe(Effect.provide(database({ path, migrations: [{ name: "2.0.3", up: statements(released) }] })))

      const fixture = world({ opens: true, records: { files } })
      const layer = layerDuties.pipe(Layer.provideMerge(Layer.mergeAll(layerUnused, fixture.layer, storeIn(root))))
      yield* Effect.gen(function*() {
        const store = yield* Store
        const records = yield* Records
        expect(yield* store.rows("duty_state")).toEqual([])
        expect(yield* store.rows("event", { kind: "duty.waited" })).toEqual([])
        const first = yield* giveAll
        expect(yield* store.rows("inbox")).toMatchObject([{ message: old, state: "dropped" }])
        expect(yield* giveAll).toEqual(first)
        expect(fixture.asked).toEqual([])
        const work = yield* records.list("pending")
        const sent = yield* store.rows("outbox")
        if (command === null) {
          expect([first, work, sent]).toEqual([[], [], []])
          return
        }
        const about = kind === "close-request" ? `request/${request}` : null
        expect(work).toMatchObject([{ value: { header: { given_by: "supervisor", holder, about, state: "open", rev: 1 } } }])
        expect(first).toMatchObject([{ who: holder, duty: { kind: "pending", subject: `pending/${work[0]!.id}`, attempt: 0 } }])
        expect(sent).toMatchObject([{ kind: "pending", message: first[0]!.id, address: holder, wakes: "yes" }])
        const { body_path, body_sha256 } = sent[0]!
        const body = yield* store.readText({ path: body_path, sha256: body_sha256 })
        expect(yield* Effect.fromResult(readMessageBody("pending", body))).toMatchObject({ about, pending: work[0]!.id, text: expect.stringContaining(command) })
      }).pipe(Effect.provide(layer))
      yield* Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        expect(yield* sql`select duty from duty_state where duty = ${duty}`).toEqual([{ duty }])
      }).pipe(Effect.provide(database({ path, migrations: projectVersions })))
    }).pipe(Effect.provide(layerFiles)))
}
