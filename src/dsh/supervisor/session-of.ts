import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { parseAddress, roleOf } from "../../core/schema/address.ts"
import type { Address } from "../../core/schema/address.ts"
import { dutyMessageId } from "../../core/schema/duties.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Slug, Uuid } from "../../core/schema/ids.ts"
import type { ChangeName, TeamRole } from "../../core/schema/ids.ts"
import type { ReviewRow, SessionRow } from "../../core/schema/tables/index.ts"
import { reviewSides, untilStopped } from "../../core/serve/sides.ts"
import { Guidance } from "../../core/services/guidance.ts"
import { Goals, Sessions } from "../../core/services/host.ts"
import type { SessionPlan } from "../../core/services/host.ts"
import { Stages } from "../../core/services/stages.ts"
import type { ChangeNow } from "../../core/services/stages.ts"
import { Store } from "../../core/services/store.ts"
import type { ProjectTables, Reads } from "../../core/services/store.ts"
import { Tree } from "../../core/services/tree.ts"
import { Workspaces } from "../../core/services/workspaces.ts"
import { reviewDuty } from "../../core/stages/facts/round.ts"
import { accountOf } from "./account.ts"
import { AtWork } from "./at-work.ts"
import { modelOf } from "./model-of.ts"
import { endSession } from "./over.ts"

// The session of an address: the one that it has, with its conversation, or a new one.

/** Which role it is, in which change, and with what the table says that it works. */
export const choiceOf = Effect.fnUntraced(function*(address: Address) {
  const parts = parseAddress(address)
  const change = "change" in parts ? parts.change : null
  const role = roleOf(address)
  if (role === "controller") return yield* new Unavailable({ needs: "a session of the controller", says: "it is the owner's chat, and its messages wait there" })
  const { effort, model, pool } = yield* modelOf(address, role, change)
  return { change, role, model, effort, account: yield* accountOf(pool) }
})
export type Choice = Effect.Success<ReturnType<typeof choiceOf>>

/** Where it works, as it has to be before each turn. */
export const bringFolder = Effect.fnUntraced(function*(address: Address, role: TeamRole) {
  const workspaces = yield* Workspaces
  // `open` made the one of a writer, and the one of who reviews a change is of one review. Who reads an architecture
  // has the base
  return role === "writer" || parseAddress(address).role === "reviewer" ? workspaces.folderOf(address) : yield* workspaces.bringUpToDate(address)
})

const noConfirmation = (address: Address) => new Unavailable({ needs: address, says: "its independent confirmation is no longer the current review attempt" })

const holdConfirmation = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, now: ChangeNow, address: Address, attempt: Uuid | undefined) {
  const key = reviewDuty(now)
  if (key === undefined || now.owes !== address || attempt === undefined) return yield* noConfirmation(address)
  const row = yield* reads.row("duty_state", key)
  const id = dutyMessageId({ ...key, given: row?.given ?? 0, attempt: row?.attempt ?? 0 })
  if (row?.passed_to != null || id !== attempt) return yield* noConfirmation(address)
})

const planReview = Effect.fnUntraced(function*(address: Address, change: ChangeName, session: Uuid, attempt: Uuid | undefined) {
  const now = yield* (yield* Stages).of(change)
  const { facts: { last, reviewResolution }, round, scope } = now
  if (last === undefined) return yield* new Unavailable({ needs: address, says: "nothing was submitted" })
  if (reviewResolution !== undefined && reviewResolution.state !== "confirming") return yield* noConfirmation(address)
  const confirmation = reviewResolution === undefined ? undefined : { change, last, round, ruling: reviewResolution.ruling.direction.at }
  if (confirmation !== undefined) yield* holdConfirmation(yield* Store, now, address, attempt)
  const review = {
    id: Uuid.make(randomUUID()),
    subject_kind: "change",
    subject: Slug.make(change),
    submission: last.number,
    architecture_rev: null,
    mode: null,
    point: null,
    round,
    scope,
    session,
    state: "running",
    text_path: null,
    text_sha256: null
  } satisfies Omit<ReviewRow, "at">
  return { review, confirmation, commit: last.commit, change }
})

/** Only what stays the same: the bytes of the prompt do not change while the conversation lasts. */
export const promptOf = Effect.fnUntraced(function*(plan: Pick<SessionPlan, "address" | "role" | "account" | "model" | "effort">) {
  const { system } = yield* (yield* Guidance).brief(plan.address, yield* (yield* Sessions).has(plan))
  return yield* (yield* Store).keepText(system)
})

const planNew = Effect.fnUntraced(function*(address: Address, { account, change, effort, model, role }: Choice, attempt: Uuid | undefined) {
  const session = Uuid.make(randomUUID())
  const code = role === "reviewer" && change !== null ? yield* planReview(address, change, session, attempt) : undefined
  // With a model that its account lacks there is no folder to prepare
  const brief = yield* promptOf({ address, role, account, model, effort })
  if (code !== undefined) {
    const base = yield* (yield* Tree).base
    yield* untilStopped(code.change, reviewSides)
    yield* (yield* Workspaces).makeForReview(address, { base, branch: code.commit })
  }
  const folder = yield* bringFolder(address, role)
  const plan = { session, address, role, change, model, effort, account, folder, also_writes: [], brief } satisfies SessionPlan
  return { plan, review: code?.review, confirmation: code?.confirmation }
})

const openNew = Effect.fnUntraced(function*(address: Address, choice: Choice, attempt: Uuid | undefined) {
  const store = yield* Store
  const { plan, review, confirmation } = yield* planNew(address, choice, attempt)
  const row: SessionRow = {
    id: plan.session,
    address,
    role: plan.role,
    change: plan.change,
    account: plan.account,
    model: plan.model,
    effort: plan.effort,
    workspace: plan.folder,
    wanted: "run",
    state: "starting",
    dsh_session: null,
    brief_path: plan.brief.path,
    brief_sha256: plan.brief.sha256,
    turn: 0,
    tokens: 0,
    last_seen_at: null,
    end_reason: null
  }
  // Together: a review with no session would be running for ever
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      if (confirmation !== undefined) {
        const now = yield* (yield* Stages).of(confirmation.change, tx)
        const { last, reviewResolution } = now.facts
        if (last?.number !== confirmation.last.number || last.commit !== confirmation.last.commit || now.round !== confirmation.round ||
            reviewResolution?.state !== "confirming" || reviewResolution.ruling.direction.at !== confirmation.ruling) return yield* noConfirmation(address)
        yield* holdConfirmation(tx, now, address, attempt)
      }
      yield* tx.insert("session", row)
      if (review !== undefined) yield* tx.insert("review", { ...review, at: tx.at })
    })
  )
  const opened = yield* (yield* Sessions).open(plan).pipe(
    Effect.tapError((error) => store.transaction((tx) => endSession(tx, row, error.message)))
  )
  const { account, effort, model, role } = plan
  yield* store.transaction((tx) =>
    Effect.andThen(
      tx.update("session", { id: row.id }, { state: "idle", dsh_session: opened.dsh_session, last_seen_at: tx.at }),
      tx.event({
        actor: "supervisor",
        kind: "session.started",
        subject: address,
        data: { session: row.id, address, role, model, effort, account, prompt_hash: plan.brief.sha256 }
      })
    ))
  return row.id
})

/** dsh starts with no session open, and one that it no longer has is made again. */
const resume = Effect.fnUntraced(function*(row: SessionRow) {
  const { address, brief_path, brief_sha256, dsh_session, id, workspace, ...rest } = row
  if (dsh_session === null || brief_path === null || brief_sha256 === null) {
    return yield* new Unavailable({ needs: address, says: "its session did not end opening" })
  }
  const brief = { path: brief_path, sha256: brief_sha256 }
  const store = yield* Store
  // Before it is there: if it takes dsh down with it, `recover` finds that it was this one
  yield* store.transaction((tx) => tx.event({ actor: "supervisor", kind: "session.resumed", subject: address, data: { session: id, address } }))
  yield* (yield* Sessions).resume({ ...rest, address, session: id, folder: workspace, also_writes: [], brief, dsh_session })
  // dsh kept it in its log, with no round. Only now is there an agent that can lose it
  yield* (yield* Goals).clear(id)
  return id
})

/** The conversation ends here, and the next turn of the address is of another one. */
export const endConversation = Effect.fnUntraced(function*(row: SessionRow, why: string) {
  yield* (yield* Sessions).close(row.id)
  yield* (yield* Store).transaction((tx) => endSession(tx, row, why))
})

const findOrOpen = Effect.fnUntraced(function*(address: Address, choice: Choice, attempt: Uuid | undefined) {
  const store = yield* Store
  const sessions = yield* Sessions
  const row = yield* store.row("session", { address, state: { not: "ended" } })
  if (row === undefined) return yield* openNew(address, choice, attempt)
  if (row.account !== choice.account) {
    // The owner changed it by hand. The conversation goes on
    yield* store.transaction((tx) => tx.update("session", { id: row.id }, { account: choice.account }))
    if ((yield* sessions.look(row.id)) !== undefined) {
      // With another window for its model it cannot change while it is open, and it comes back with the new one
      yield* sessions.useAccount(row.id, choice.account).pipe(Effect.catch(() => sessions.close(row.id)))
    }
  }
  if ((yield* sessions.look(row.id)) !== undefined) return row.id
  // dsh does not open one in a folder that is not there
  yield* bringFolder(address, choice.role)
  return yield* resume({ ...row, account: choice.account }).pipe(
    Effect.catch((error) =>
      Effect.gen(function*() {
        // Somebody else was opening it, and it goes on as it was
        if ((yield* sessions.look(row.id)) !== undefined) return row.id
        yield* store.transaction((tx) => endSession(tx, row, error.message))
        return yield* openNew(address, choice, attempt)
      })
    )
  )
})

/** The id of the session of an address, open in dsh, with the account that it has to use now. */
export const sessionOf = (address: Address, choice: Choice, attempt?: Uuid) =>
  Effect.flatMap(AtWork, ({ opening }) => opening.withPermit(findOrOpen(address, choice, attempt)))
