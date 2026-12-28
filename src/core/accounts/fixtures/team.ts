import { Effect, Layer } from "effect"
import { layerRecords } from "../../../../test/support/records.ts"
import { layerStore } from "../../../../test/support/store.ts"
import { defaultProject } from "../../../../test/support/world.ts"
import { someDay } from "../../../../test/support/clock.ts"
import { itemFile, requestFile } from "../../../programs/owner-side/fixtures/desk.ts"
import { providers as someProviders } from "../../records/fixtures/machine.ts"
import { Address, parseAddress, roleOf } from "../../schema/address.ts"
import { printYaml } from "../../schema/codec.ts"
import { AccountId, ChangeName, Commit, ItemId, Line, Time, Uuid } from "../../schema/ids.ts"
import type { AccountWindowRow, ChangeRow, SessionRow } from "../../schema/tables/index.ts"
import { MachineStore, Store } from "../../services/store.ts"
import { layerMachine } from "./computer.ts"
import type { Machine } from "./computer.ts"
import { randomUUID } from "node:crypto"

// A project with two requests: the owner put a limit in the first one, and none in the second one. Its writers and its
// CTOs work with a plan, and its reviewers with a key.

export const limited = "2026-12-22-fechas"
export const other = "2026-12-22-totales"

const pools = (roles: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(defaultProject.roles).map(([role, row]) => [role, { ...row, pool: roles[role] ?? row.pool }]))

export const teamFiles = (limit: object | null, more: Readonly<Record<string, string>> = {}) => ({
  "project.yaml": printYaml({ ...defaultProject, roles: pools({ reviewer: "spare" }) }),
  [`requests/${limited}.md`]: requestFile({ state: "taken", items: ["WEB-001"], limit }),
  [`requests/${other}.md`]: requestFile({ state: "taken", items: ["WEB-002"] }, "Quiero totales.", "Totales"),
  "backlog/WEB-001.md": itemFile("WEB-001", { request: limited }),
  "backlog/WEB-002.md": itemFile("WEB-002", { request: other }),
  "backlog/WEB-003.md": itemFile("WEB-003", { request: "upkeep" }),
  ...more
})

export const byHours = { words: "de noche no", not_between: ["22:00", "08:00"], time_zone: "UTC", until_used_percent: null }
export const byShare = { words: "hasta la mitad de la semana", not_between: null, time_zone: "UTC", until_used_percent: 50 }

/** The plan can be read, as the ones of a real file. */
export const thatIsRead = someProviders.providers.map((one) =>
  one.id === "plan" ? { ...one, left: { source: "a-reader", gives: ["percent"] as const, needs: "a program", version: "1" } } : one)

export const layerTeam = (files: Readonly<Record<string, string>>, machine: Machine = {}) =>
  Layer.mergeAll(layerRecords({ files }), layerStore).pipe(Layer.provideMerge(layerMachine({ providers: thatIsRead, ...machine })))

export const change = (name: string, item: string | null, more: Partial<ChangeRow> = {}): ChangeRow => ({
  name: ChangeName.make(name),
  item: item === null ? null : ItemId.make(item),
  line: Line.make("web"),
  kind: "fix",
  writer: Address.make(`writer/${name}`),
  opened_base: Commit.make("a".repeat(40)),
  into: null,
  swarm: false,
  state: "open",
  touches: "unknown",
  opened_at: Time.make(someDay),
  ended_at: null,
  ...more
})

export const opens = (...changes: ReadonlyArray<ChangeRow>) =>
  Effect.flatMap(Store, (store) => store.transaction((tx) => Effect.forEach(changes, (one) => tx.insert("change", one), { discard: true })))

export const session = (address: string, more: Partial<SessionRow> = {}): SessionRow => {
  const parts = parseAddress(Address.make(address))
  return {
    id: Uuid.make(randomUUID()),
    address: Address.make(address),
    role: roleOf(Address.make(address)) as SessionRow["role"],
    change: "change" in parts ? parts.change : null,
    account: AccountId.make("plan-1"),
    model: "model-a",
    effort: "high",
    workspace: "/facturas",
    wanted: "run",
    state: "idle",
    dsh_session: "one",
    brief_path: null,
    brief_sha256: null,
    turn: 1,
    tokens: 0,
    last_seen_at: null,
    end_reason: null,
    ...more
  }
}

export const works = (...sessions: ReadonlyArray<SessionRow>) =>
  Effect.flatMap(Store, (store) => store.transaction((tx) => Effect.forEach(sessions, (one) => tx.insert("session", one), { discard: true })))

/** What was read of the week of the plan. */
export const week = (used_percent: number, more: Partial<AccountWindowRow> = {}) =>
  Effect.flatMap(MachineStore, (machine) =>
    machine.transaction((tx) =>
      tx.put("account_window", {
        account: AccountId.make("plan-1"),
        window: "week",
        minutes: 10_080,
        used_percent,
        amount: null,
        currency: null,
        resets_at: Time.make("2026-12-27T10:00:00.000Z"),
        read_at: Time.make(someDay),
        source: "a-reader",
        error: null,
        ...more
      })))
