import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { enter, readLine, waitName } from "../../../core/admission/line.ts"
import type { WaitingPurpose } from "../../../core/admission/line.ts"
import { Address, parseAddress } from "../../../core/schema/address.ts"
import { dutyId } from "../../../core/schema/duties.ts"
import type { DutyKind, PriorityClass, WaitsFor } from "../../../core/schema/duties.ts"
import { sha256 } from "../../../core/schema/hash.ts"
import { AccountId, ProjectName, Time, Uuid } from "../../../core/schema/ids.ts"
import type { TeamRole } from "../../../core/schema/ids.ts"
import type { AccountStateRow, DutyStateRow, SessionRow } from "../../../core/schema/tables/index.ts"
import { MachineStore, Store } from "../../../core/services/store.ts"

// The rows that the supervisor writes about what waits.

export const waitingSince = Time.make("2026-12-23T11:30:00.000Z")

export const duty = (kind: DutyKind, subject: string, address: string, more: Partial<DutyStateRow> = {}) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      tx.insert("duty_state", {
        duty: dutyId({ kind, subject: subject as never, address: Address.make(address) }),
        revision: sha256(`${kind} ${subject}`),
        since: Time.make("2026-12-23T11:00:00.000Z"),
        given: 0,
        attempt: 0,
        waits_for: null,
        waits_since: more.waits_for == null ? null : waitingSince,
        passed_to: null,
        ...more
      })
    ))

export const session = (address: string, account: string, more: Partial<SessionRow> = {}) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      tx.insert("session", {
        id: Uuid.make(randomUUID()),
        address: Address.make(address),
        role: parseAddress(Address.make(address)).role as TeamRole,
        change: null,
        account: AccountId.make(account),
        model: "model-a",
        effort: "high",
        workspace: "/w",
        wanted: "run",
        state: "idle",
        dsh_session: null,
        brief_path: null,
        brief_sha256: null,
        turn: 3,
        tokens: 0,
        last_seen_at: Time.make("2026-12-23T11:00:00.000Z"),
        end_reason: null,
        ...more
      })
    ))

export const spent = (account: string, more: Partial<AccountStateRow> = {}) =>
  Effect.flatMap(MachineStore, (store) =>
    store.transaction((tx) =>
      tx.put("account_state", {
        account: AccountId.make(account),
        state: "spent",
        places: 2,
        resets_at: null,
        next_try_at: null,
        seen_at: null,
        ask_at: null,
        ...more
      })
    ))

/** As the admission writes that one of this project has no place. It says so again while it waits, and is over in half a minute. */
export const inLine = (purpose: WaitingPurpose, its: PriorityClass, waits_for: WaitsFor, says: string, who: { readonly address?: string; readonly account?: string } = {}) =>
  Effect.flatMap(MachineStore, (store) =>
    store.transaction((tx) =>
      Effect.gen(function*() {
        const account = who.account === undefined ? null : AccountId.make(who.account)
        const name = waitName({ purpose, account, project: ProjectName.make("facturas") }, who.address ?? randomUUID())
        yield* enter(tx, yield* readLine(tx, Date.parse(tx.at)), name, { class: its, since: waitingSince, weight: 1024, waits_for, says })
      })))
