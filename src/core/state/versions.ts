import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { statements } from "../../platform/sqlite.ts"
import type { Migration } from "../../platform/sqlite.ts"
import { machineTables, projectTables } from "../schema/tables/index.ts"

// The steps of each store, from an empty file to the tables of now. A step that was released never changes: a table that
// changes after that gets a new step, and the first one keeps its old statements, written here. versions.test.ts fails when
// the steps and the tables of src/core/schema/tables do not give the same.

const start = (tables: Readonly<Record<string, { readonly sql: ReadonlyArray<string> }>>): Migration => ({
  name: "start",
  up: statements(Object.values(tables).flatMap((one) => one.sql))
})

// The two mailboxes as released in 2.0.3, including the kind that was retired.
const kindCheck =
  " check (kind in ('change.assigned', 'change.amended', 'checks.passed', 'checks.failed', 'review.requested', 'review.failed', " +
  "'change.rethink', 'change.directed', 'piece.ready', 'research.asked', 'research.answered', 'architecture.asked', " +
  "'architecture.ready', 'change.approve', 'merge.conflict', 'merge.failed', 'change.merged', 'change.abandoned', " +
  "'request.confirmed', 'request.done', 'request.returned', 'decision.asked', 'decision.answered', 'notice', 'flag', " +
  "'trigger.near', 'credential.due', 'deploy.finished', 'deploy.failed', 'leak.detected', 'provider.notice', 'spend.over', " +
  "'restore.due', 'goal.changed', 'duty', 'duty.escalated', 'question', 'reply', 'stop', 'product.asked', 'product.replied', " +
  "'product.answered', 'product.closed'))"

const inbox = {
  name: "inbox",
  columns: "message, address, kind, subject, from_address, reply_to, wakes, state, given_to, attempts, body_path, body_sha256, at",
  sql: [
    `create table inbox (
    message text not null,
    address text not null,
    kind text not null${kindCheck},
    subject text not null,
    from_address text not null,
    reply_to text,
    wakes text not null check (wakes in ('yes', 'no', 'stops', 'enters')),
    state text not null check (state in ('waiting', 'given', 'done', 'dropped')),
    given_to text,
    attempts integer not null,
    body_path text not null,
    body_sha256 text not null,
    at text not null,
    primary key (message, address)
  ) strict`,
    "create index inbox_waiting on inbox (address, state)"
  ]
} as const
const outbox = {
  name: "outbox",
  columns: "message, channel, from_address, address, copy_to, kind, subject, reply_to, wakes, body_path, body_sha256, posted_at, bus_id",
  sql: [
    `create table outbox (
    message text primary key not null,
    channel text not null,
    from_address text not null,
    address text not null,
    copy_to text,
    kind text not null${kindCheck},
    subject text not null,
    reply_to text,
    wakes text not null check (wakes in ('yes', 'no', 'stops', 'enters')),
    body_path text not null,
    body_sha256 text not null,
    posted_at text,
    bus_id text
  ) strict`,
    "create index outbox_waiting on outbox (message) where bus_id is null"
  ]
} as const

/** Keep arrival order even where earlier messages left gaps. Only the waiting indexes refer to these tables. */
const withoutKindCheck = ({ name, columns, sql: [create, index] }: typeof inbox | typeof outbox) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const [table] = yield* sql<{ sql: string }>`select sql from sqlite_schema where type = 'table' and name = ${name}`
    if (!table?.sql.includes("check (kind in (")) return
    yield* statements([
      create.replace(name, `new_${name}`).replace(kindCheck, ""),
      `insert into new_${name} (rowid, ${columns}) select rowid, ${columns} from ${name}`,
      `drop table ${name}`,
      `alter table new_${name} rename to ${name}`,
      index
    ])
  })

export const projectVersions: ReadonlyArray<Migration> = [
  start({ ...projectTables, inbox, outbox }),
  {
    name: "message kinds in code",
    up: Effect.gen(function*() {
      yield* withoutKindCheck(inbox)
      yield* withoutKindCheck(outbox)
    })
  }
]
const { account_low, ...firstMachineTables } = machineTables
export const machineVersions: ReadonlyArray<Migration> = [
  start(firstMachineTables),
  { name: "low account notices", up: statements(account_low.sql) }
]
