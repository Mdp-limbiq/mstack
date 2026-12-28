import { Effect } from "effect"
import { betweenTurns, compactBetweenTurnsAt, leastBetweenTurns, stretchOf } from "../../core/accounts/compaction.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import type { SessionRow } from "../../core/schema/tables/index.ts"
import { Accounts } from "../../core/services/accounts.ts"
import { Jobs, Sessions } from "../../core/services/host.ts"
import type { SessionNow } from "../../core/services/host.ts"
import { Store } from "../../core/services/store.ts"
import { AtWork } from "./at-work.ts"
import { promptOf } from "./session-of.ts"

/** What arrives waits meanwhile. */
const longest = "10 minutes"

/** The conversation is new in any case, so what changed in the project or in mstack enters now. */
const newPrompt = Effect.fnUntraced(function*(row: SessionRow) {
  const store = yield* Store
  const prompt = yield* promptOf(row)
  if (prompt.sha256 === row.brief_sha256) return
  yield* store.transaction((tx) => tx.update("session", { id: row.id }, { brief_path: prompt.path, brief_sha256: prompt.sha256 }))
  // It is given only when a session opens
  yield* (yield* Sessions).close(row.id)
})

const isAsItWas = ({ address }: SessionRow, error: Error) =>
  Effect.logInfo(`the conversation of ${address} is as long as it was: ${error.message}`)

/** Makes the conversation of a CTO shorter between two turns, in the background. Gives whether its session has to wait. */
export const shorten = Effect.fnUntraced(function*(row: SessionRow, now: SessionNow | undefined) {
  const { shortened, well } = yield* AtWork
  const known = shortened.get(row.id)
  if (known !== undefined) return known === "running"
  if ((row.role !== "general-cto" && row.role !== "line-cto") || now === undefined || now.tokens <= leastBetweenTurns || !well.has(row.id)) return false
  const mostTokens = yield* Effect.flatMap(Accounts, (accounts) => accounts.now(row.account)).pipe(
    Effect.map(({ provider }) => compactBetweenTurnsAt(stretchOf(provider.cache))),
    Effect.orElseSucceed(() => betweenTurns)
  )
  if (now.tokens <= mostTokens) return false
  const store = yield* Store
  const sessions = yield* Sessions
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof newPrompt>>>()
  const isOver = Effect.sync(() => void shortened.set(row.id, "done"))
  shortened.set(row.id, "running")
  const work = sessions.compactNow(row.id).pipe(
    Effect.timeoutOrElse({ duration: longest, orElse: () => Effect.fail(new Unavailable({ needs: "a shorter conversation", says: `it did not end in ${longest}` })) }),
    Effect.flatMap((done) => done === "done" ? newPrompt(row) : Effect.void),
    // It goes on with the conversation that it has. The limit inside a turn is of dsh
    Effect.catch((error) => isAsItWas(row, error)),
    Effect.ensuring(isOver),
    // It wakes the loop
    Effect.andThen(store.transaction((tx) => tx.update("session", { id: row.id }, { last_seen_at: tx.at }))),
    Effect.asVoid,
    Effect.provideContext(context)
  )
  // With the session: one of the same address may have ended while this was done to it, and its name is taken until then
  return yield* (yield* Jobs).start(`shorten ${row.address} ${row.id.slice(0, 8)}`, work).pipe(
    Effect.as(true),
    // With no job nobody would say that it is over, and what waits for this address would wait for ever
    Effect.onError(() => isOver),
    Effect.catch((error) => Effect.as(isAsItWas(row, error), false))
  )
})
