import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import { layer as layerFiles } from "../../platform/files.ts"
import { database, migrate } from "../../platform/sqlite.ts"
import { machineTables, projectTables } from "../schema/tables/index.ts"
import { Files } from "../services/platform.ts"
import { rowsOf } from "./rows.ts"
import { machineVersions, projectVersions } from "./versions.ts"

const newStore = (migrations: typeof projectVersions) =>
  Layer.unwrap(Effect.gen(function*() {
    return database({ path: join(yield* (yield* Files).temporaryFolder("versions-"), "state.db"), migrations })
  })).pipe(Layer.provide(layerFiles))

const listed = "select type, name, tbl_name, sql from sqlite_schema where name not like 'sqlite_%' order by name"

it.live.each([
  ["a project", projectVersions, projectTables],
  ["the computer", machineVersions, machineTables]
] as const)("the steps of the store of %s end in the tables of now", ([, versions, tables]) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const direct = new DatabaseSync(":memory:")
    for (const one of Object.values(tables)) for (const statement of one.sql) direct.exec(statement)
    const expected = direct.prepare(listed).all().map((row) => ({ ...row }))
    direct.close()
    expect((yield* sql.unsafe(listed)).map((row) => ({ ...row }))).toEqual(expected)
    expect(yield* sql`pragma user_version`).toEqual([{ user_version: versions.length }])
  }).pipe(Effect.provide(newStore(versions))))

it.live("adds low quota marks to an old machine store without changing its readings", () =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql`insert into account_window values ('main', 'week', 10080, 98, null, null, null, '2026-12-23T12:00:00Z', 'plan', null)`
    const before = yield* sql`select * from account_window`
    yield* migrate("machine.db", machineVersions)
    expect(yield* sql`select * from account_window`).toEqual(before)
    expect(yield* sql`select * from account_low`).toEqual([])
  }).pipe(Effect.provide(newStore(machineVersions.slice(0, 1)))))

it.live("reads a 2.0.3 store with retired rows and keeps the cost of the writer", () =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const { rows } = rowsOf(sql, projectTables, "test").reads
    const id = "00000000-0000-4000-8000-000000000001"
    const at = "2026-12-23T10:00:00.000Z"
    const hash = "a".repeat(64)
    yield* sql`insert into change values ('a', null, 'web', 'fix', 'writer/a', '1a2b3c4d', 'b', 0, 'joined', '[]', ${at}, ${at})`
    yield* sql`insert into session_time values (${id}, '2026-12-23', 'swarm-lead', 0, 0, 0, 0)`
    yield* sql`insert into usage values (${id}, 1, 'turn', 'main', 'model', 'swarm-lead', 'b', 30, 0, 0, 0, 0, ${at})`
    yield* sql`insert into duty_state values ('join:b:writer/b', ${hash}, ${at}, 0, 0, 'pieces', ${at}, null)`
    yield* sql`insert into inbox values (${id}, 'writer/b', 'piece.ready', 'b', 'supervisor', null, 'yes', 'waiting', null, 0, 'body', ${hash}, ${at})`
    yield* sql`insert into event values (1, ${at}, 'supervise', 'piece.ready', 'b', '{}'), (2, ${at}, 'supervise', 'service.started', 'dsh', '{}')`
    yield* sql`insert into event values (3, ${at}, 'supervise', 'duty.waited', 'join:b:writer/b', '{"duty":"join:b:writer/b","role":"swarm-lead","waits_for":"account","seconds":1}')`
    yield* sql`insert into duty_state values ('approve:b:line-cto/web', ${hash}, ${at}, 0, 1, 'reply', ${at}, 'general-cto')`
    yield* sql`insert into event values (4, ${at}, 'supervise', 'duty.waited', 'approve:b:line-cto/web', '{"duty":"approve:b:line-cto/web","role":"line-cto","waits_for":"reply","seconds":1}')`
    yield* sql`insert into event values (5, ${at}, 'reviewer/b', 'change.approve', 'b', '{}')`
    expect(yield* rows("event")).toMatchObject([{ seq: 2 }])
    expect(yield* sql`select duty from duty_state where duty like 'approve:%'`).toEqual([{ duty: "approve:b:line-cto/web" }])
    const old = "2026-12-23-old"
    const reader = `reviewer/architecture/${old}/judge`
    for (const kind of ["architect", "decide-architecture", "read-architecture"]) {
      const duty = kind + ":" + old + ":" + reader
      yield* sql`insert into event (at, actor, kind, subject, data) values (${at}, 'supervise', 'duty.waited', ${duty}, ${JSON.stringify({ duty, role: "reviewer", waits_for: "account", seconds: 1 })})`
      yield* sql`insert into duty_state values (${duty}, ${hash}, ${at}, 0, 0, null, null, null)`
    }
    for (const [kind, to, from] of [
      ["architecture.asked", `architect/${old}`, "general-cto"],
      ["architecture.ready", "general-cto", reader],
      ["review.requested", reader, `architect/${old}`],
      ["review.failed", "general-cto", reader]
    ] as const) {
      yield* sql`insert into inbox values (${kind}, ${to}, ${kind}, ${old}, ${from}, null, 'yes', 'waiting', null, 0, 'body', ${hash}, ${at})`
    }
    for (const table of ["change", "session_time", "duty_state", "inbox"]) expect(yield* rows(table)).toEqual([])
    expect(yield* rows("event", {}, { order: ["seq"], limit: 1 })).toMatchObject([{ seq: 2 }])
    expect(yield* rows("event", { kind: "duty.waited" })).toEqual([])
    expect(yield* rows("usage")).toMatchObject([{ role: "writer", tokens_in: 30 }])
  }).pipe(Effect.provide(newStore(projectVersions))))
