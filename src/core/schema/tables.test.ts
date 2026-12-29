import { DatabaseSync } from "node:sqlite"
import type { SQLInputValue } from "node:sqlite"
import { Result, Schema } from "effect"
import type { SchemaAST } from "effect"
import { describe, expect, it } from "vitest"
import { machineTables, projectTables } from "./index.ts"
import { table } from "./tables/table.ts"

type AnyTable = { readonly name: string; readonly row: Schema.Struct<Schema.Struct.Fields>; readonly sql: ReadonlyArray<string> }
const stores: Readonly<Record<string, Readonly<Record<string, AnyTable>>>> = { project: projectTables, machine: machineTables }
const all = Object.entries(stores).flatMap(([store, tables]) => Object.entries(tables).map(([key, one]) => ({ store, key, one })))

const created = (one: AnyTable) => {
  const db = new DatabaseSync(":memory:")
  for (const statement of one.sql) db.exec(statement)
  return db
}

/** What the schema gives to SQLite for one column: the types, and whether it may be null. */
const encodedTypes = (ast: SchemaAST.AST): ReadonlySet<string> => {
  if (ast._tag === "Union") return new Set(ast.types.flatMap((type) => [...encodedTypes(type)]))
  if (ast._tag === "Literal") return new Set([typeof ast.literal])
  return new Set([{ String: "string", Number: "number", Null: "null", TemplateLiteral: "string" }[ast._tag as string] ?? ast._tag])
}

const differences = (one: AnyTable) => {
  const db = created(one)
  const columns = db.prepare(`pragma table_info("${one.name}")`).all() as unknown as ReadonlyArray<{ name: string; type: string; notnull: number }>
  db.close()
  const inSql = columns.map(({ name, type, notnull }) => `${name} ${type === "TEXT" ? "string" : "number"}${notnull === 1 ? "" : " or null"}`)
  const inSchema = Object.entries(one.row.fields).map(([name, field]) => {
    const types = encodedTypes(Schema.toEncoded(field as Schema.Top).ast)
    return `${name} ${[...types].filter((type) => type !== "null").join("|")}${types.has("null") ? " or null" : ""}`
  })
  return { inSql, inSchema }
}

describe("each table", () => {
  it.each(all)("$store $key: the SQL and the schema have the same columns", ({ key, one }) => {
    expect(one.name).toBe(key)
    const { inSql, inSchema } = differences(one)
    // An alias of the rowid is never null, and SQLite does not say so.
    expect(inSql.map((column) => (column === "seq number or null" ? "seq number" : column))).toEqual(inSchema)
  })

  it("a difference is seen", () => {
    const wrong = table("wrong", { a: Schema.String, b: Schema.NullOr(Schema.Int) }, "create table wrong (a integer not null, c integer not null) strict")
    const { inSql, inSchema } = differences(wrong)
    expect(inSql).toEqual(["a number", "c number"])
    expect(inSchema).toEqual(["a string", "b number or null"])
  })
})

describe("stored tables", () => {
  // Keep the layout that existing projects and machines open, including hashes of texts kept in files.
  const columns = {
    project: {
      event: "seq at actor kind subject data",
      intent: "id kind subject data at done_at",
      change: "name item line kind writer opened_base into swarm state touches opened_at ended_at",
      submission: "change number commit tree quick_key full_key conflict report_path report_sha256 at",
      direction: "change submission to text_path text_sha256 one_more by at",
      check_result: "tree_key suite attempt asked_by state exit_code log_path seconds started_at ended_at",
      review: "id subject_kind subject submission architecture_rev mode point round scope session state text_path text_sha256 at",
      approval: "change commit by at",
      batch: "id base_commit tip_commit tip_tree state at",
      batch_member: "batch position change submission link_commit result",
      session: "id address role change account model effort workspace wanted state dsh_session brief_path brief_sha256 turn tokens last_seen_at end_reason",
      inbox: "message address kind subject from_address reply_to wakes state given_to attempts body_path body_sha256 at",
      outbox: "message channel from_address address copy_to kind subject reply_to wakes body_path body_sha256 posted_at bus_id",
      unwritten_text: "sha256 text",
      bus_cursor: "generation position",
      duty_state: "duty revision since given attempt waits_for waits_since passed_to",
      runbook_run: "runbook due_at session state report_path report_sha256 at",
      flag: "id subject text_path text_sha256 state settled_by at",
      call: "request_id program version input_hash exit_code seconds failure output at",
      failure: "fingerprint program version class frames first_at last_at count",
      service: "name port pid pid_started_at seen_at",
      process: "id purpose session marker pid pid_started_at group state",
      serve: "change side state commit unsaved port_base pid pid_started_at log_path asked_by asked_at ready_at ended_at end_reason",
      usage: "session turn purpose account model role change tokens_in tokens_cached tokens_written tokens_out searches at",
      session_time: "session day role llm_ms tool_ms ttft_ms ttft_steps",
      shown: "item text_hash at",
      lease: "name holder expires_at",
      infra_event: "id kind subject facts at answered_at did"
    },
    machine: {
      slot: "id project purpose weight port_base pid pid_started_at at",
      forward: "host project change side remote_port local_port at",
      waiting: "project purpose class since",
      account_state: "account state places resets_at next_try_at seen_at ask_at",
      account_window: "account window minutes used_percent amount currency resets_at read_at source error",
      account_low: "project account window resets_at read_at sent",
      call: "request_id program version input_hash exit_code seconds failure output at",
      failure: "fingerprint program version class frames first_at last_at count",
      salt: "name value at",
      wake: "project chat event_seq at taken_at",
      pending: "project request_id program arguments input_path at tried_at",
      lease: "name holder expires_at"
    }
  }

  it.each(["project", "machine"] as const)("retains the tables and columns of the %s store", (store) => {
    const actual = Object.entries(stores[store]!).map(([name, one]) => [name, Object.keys(one.row.fields).join(" ")])
    expect(Object.fromEntries(actual)).toEqual(columns[store])
  })
})

describe("a row", () => {
  const at = "2026-12-23T10:00:00Z"
  const roundTrip = (one: AnyTable, row: Record<string, unknown>) => {
    const schema = one.row as unknown as Schema.Codec<Record<string, unknown>, Record<string, SQLInputValue>>
    const decoded = Result.getOrThrow(Schema.decodeUnknownResult(schema)(row))
    const encoded = Result.getOrThrow(Schema.encodeUnknownResult(schema)(decoded))
    const names = Object.keys(encoded)
    const db = created(one)
    try {
      db.prepare(`insert into "${one.name}" (${names.map((name) => `"${name}"`).join(", ")}) values (${names.map(() => "?").join(", ")})`).run(
        ...names.map((name) => encoded[name] as SQLInputValue)
      )
      const [read] = db.prepare(`select * from "${one.name}"`).all()
      return { decoded, read: Result.getOrThrow(Schema.decodeUnknownResult(schema)(read)) }
    } finally {
      db.close()
    }
  }

  it("goes to SQLite and comes back, with its lists and its yes and no", () => {
    const change = { name: "a", item: null, line: "web", kind: "fix", writer: "writer/a", opened_base: "1a2b3c4d", into: null, swarm: 0, state: "open", touches: '["src/a"]', opened_at: at, ended_at: null }
    const { decoded, read } = roundTrip(projectTables.change, change)
    expect(read).toEqual(decoded)
    expect(read).toMatchObject({ swarm: false, touches: ["src/a"] })
    const event = { seq: 1, at, actor: "writer/a", kind: "session.started", subject: "a", data: '{"n":1}' }
    expect(roundTrip(projectTables.event, event).read).toMatchObject({ data: { n: 1 } })
  })

  it("with a word that is not of the column is refused by SQLite too", () => {
    const db = created(projectTables.intent)
    const insert = db.prepare("insert into intent (id, kind, subject, data, at) values (?, ?, ?, ?, ?)")
    insert.run("a", "open", "x", "{}", at)
    expect(() => insert.run("b", "close", "x", "{}", at)).toThrow(/CHECK/)
    db.close()
  })

  /** How many rows the table has after all of these. */
  const inserted = (one: AnyTable, ...rows: ReadonlyArray<Record<string, SQLInputValue>>) => {
    const db = created(one)
    try {
      for (const row of rows) {
        const names = Object.keys(row)
        db.prepare(`insert into "${one.name}" (${names.map((name) => `"${name}"`).join(", ")}) values (${names.map(() => "?").join(", ")})`).run(...Object.values(row))
      }
      return db.prepare(`select * from "${one.name}"`).all().length
    } finally {
      db.close()
    }
  }

  it("of inbox is one for each message and address", () => {
    const row = {
      message: "m", address: "writer/a", kind: "review.failed", subject: "a", from_address: "reviewer/a",
      wakes: "yes", state: "waiting", attempts: 0, body_path: "x", body_sha256: "x", at
    }
    expect(inserted(projectTables.inbox, row, { ...row, address: "general-cto", wakes: "no" })).toBe(2)
    expect(() => inserted(projectTables.inbox, row, row)).toThrow(/UNIQUE/)
  })

  it("of duty_state is one for each duty and revision", () => {
    const row = { duty: "write:a:writer/a", revision: "1", since: at, given: 0, attempt: 0 }
    expect(inserted(projectTables.duty_state, row, { ...row, revision: "2" })).toBe(2)
    expect(() => inserted(projectTables.duty_state, row, row)).toThrow(/UNIQUE/)
    // What it waits for, and since when, go together
    expect(inserted(projectTables.duty_state, { ...row, waits_for: "account", waits_since: at })).toBe(1)
    expect(() => inserted(projectTables.duty_state, { ...row, waits_for: "account" })).toThrow(/CHECK/)
  })

  it("of batch_member says which submission went in", () => {
    const row = { batch: "b-0001", position: 1, change: "a", submission: 2, link_commit: null, result: "put_back" }
    expect(roundTrip(projectTables.batch_member, row).read).toEqual(row)
    expect(() => inserted(projectTables.batch_member, { batch: "b-0001", position: 1, change: "a", result: "waiting" })).toThrow(/NOT NULL/)
  })

  it("of slot never has the ports of another one", () => {
    const row = { id: "a", project: "p", purpose: "serve", weight: 1024, port_base: 41000, pid: 1, pid_started_at: "x", at }
    expect(inserted(machineTables.slot, row, { ...row, id: "b", purpose: "check", port_base: 41010 })).toBe(2)
    expect(inserted(machineTables.slot, { ...row, purpose: "device", port_base: null }, { ...row, id: "b", purpose: "session", port_base: null })).toBe(2)
    expect(() => inserted(machineTables.slot, row, { ...row, id: "b" })).toThrow(/UNIQUE/)
    expect(() => inserted(machineTables.slot, { ...row, port_base: 41005 })).toThrow(/CHECK/)
    expect(Schema.is(machineTables.slot.row.fields.port_base)(41005)).toBe(false)
  })

  it("of serve is one for each side of a change, and the rest of it is null until it starts", () => {
    const row = { change: "a", side: "branch", state: "wanted", asked_by: "reviewer/a", asked_at: at }
    const rest = { commit: null, unsaved: null, port_base: null, pid: null, pid_started_at: null, log_path: null, ready_at: null, ended_at: null, end_reason: null }
    expect(roundTrip(projectTables.serve, { ...row, ...rest }).read).toEqual({ ...row, ...rest })
    expect(inserted(projectTables.serve, row, { ...row, side: "base" })).toBe(2)
    expect(() => inserted(projectTables.serve, row, row)).toThrow(/UNIQUE/)
  })

  it("of forward never has a port of this computer twice", () => {
    const row = { host: "server", project: "p", change: "a", side: "change", remote_port: 41000, local_port: 41000, at }
    expect(roundTrip(machineTables.forward, row).read).toEqual(row)
    expect(() => inserted(machineTables.forward, row, { ...row, change: "b" })).toThrow(/UNIQUE/)
  })

  it("of the cursor is only one", () => {
    const db = created(projectTables.bus_cursor)
    db.exec("insert into bus_cursor values ('a', 1)")
    expect(() => db.exec("insert into bus_cursor values ('b', 1)")).toThrow(/UNIQUE/)
    db.close()
  })
})
