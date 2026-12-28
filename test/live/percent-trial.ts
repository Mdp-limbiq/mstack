import { Effect } from "effect"
import { join } from "node:path"
import { AccountId } from "../../src/core/schema/ids.ts"
import type { AccountWindowRow } from "../../src/core/schema/tables/index.ts"
import { Accounts } from "../../src/core/services/accounts.ts"
import { measureCache } from "../path/cache.ts"
import { layerComputer } from "../path/computer.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import type { Result, Trial } from "./trials.ts"

// Whether what the owner's own program says of its plan moves when a role works with that plan through pi. It starts no
// turn of that program: it only asks it what is left. The account needs its folder: `mstack account add` asks for it.

/** Each one is a session of twenty calls. A plan with much room may need several to move one point. */
const mostRounds = 10

const lineOf = ({ error, resets_at, used_percent, window }: AccountWindowRow) =>
  error === null ? `${window} ${used_percent ?? "?"}%, until ${resets_at ?? "nobody says when"}` : `${window}: ${error}`

export const tryPercent = Effect.fnUntraced(function*({ account, effort, env, home, model }: Trial) {
  const layer = layerComputer(join(home, ".mstack"))
  const read = Effect.flatMap(Accounts, (accounts) => accounts.readLeft(AccountId.make(account))).pipe(Effect.provide(layer))
  const options = {
    providers: Effect.flatMap(Accounts, (accounts) => accounts.providers).pipe(Effect.orDie, Effect.provide(layer)),
    env: { ...env, MSTACK_TRY_ACCOUNT: account, MSTACK_TRY_MODEL: model, MSTACK_TRY_EFFORT: effort }
  }
  const usedOf = (rows: ReadonlyArray<AccountWindowRow>) => new Map(rows.map((one) => [one.window, one]))

  const before = yield* read
  const lines = ["before", ...before.map(lineOf)]
  if (before.every(({ used_percent }) => used_percent === null) || before.some(({ error }) => error !== null)) {
    return { isGood: false, lines: [...lines, "nobody can say what is used, so nothing was run"] } satisfies Result
  }
  const first = usedOf(before)
  for (let round = 1; round <= mostRounds; round++) {
    const world = { ...yield* makeWorld({ inside: outsideTemporary }), home, mstackHome: join(home, ".mstack") }
    const { requests } = yield* measureCache(world, "", options)
    const now = yield* read
    lines.push(`after ${round} ${round === 1 ? "session" : "sessions"}, the last one of ${requests.length} requests`, ...now.map(lineOf))
    // A window that began again says nothing
    const moved = now.filter(({ resets_at, used_percent, window }) => {
      const its = first.get(window)
      return its !== undefined && its.resets_at === resets_at && (used_percent ?? 0) > (its.used_percent ?? 0)
    })
    if (moved.length > 0) return { isGood: true, lines: [...lines, `it moves: ${moved.map(({ window }) => window).join(", ")}`] } satisfies Result
  }
  return { isGood: false, lines: [...lines, `it did not move after ${mostRounds} sessions`] } satisfies Result
}, Effect.scoped)
