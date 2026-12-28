import type { StreamChunk, TokenUsage } from "@deepseek-ai/dsh-llm"
import { Effect } from "effect"
import { costOfRequest, isKey, keepMonth, monthIsReached } from "../../core/accounts/monthly.ts"
import type { Key, UsedNow } from "../../core/accounts/monthly.ts"
import type { AccountId, Time } from "../../core/schema/ids.ts"
import type { ModelPrice } from "../../core/schema/machine/index.ts"
import { Accounts } from "../../core/services/accounts.ts"
import type { MachineStore } from "../../core/services/store.ts"

// What each request with a key costs, against the month that the owner gave it: 10-accounts.md. It is here, and not in what
// a turn says of its tokens, because here goes every request: the ones of a turn, of its subagents and of a summary.

/** Nobody knows what it would cost, so its limit could not be held. */
export const noPrice = "MSTACK_NO_PRICE"
const notCounted = "TRANSPORT"

export interface KeyNow {
  readonly key: Key
  readonly price: ModelPrice
}

export type MayAsk =
  /** A plan, or a key with no limit in mstack. */
  | { readonly _tag: "NotCounted" }
  | ({ readonly _tag: "Counted" } & KeyNow)
  | { readonly _tag: "Over"; readonly until: Time; readonly says: string }
  | { readonly _tag: "No"; readonly code: string; readonly says: string }

/** Before each request. It looks at the file and at the month each time: the owner changes the limit with no restart. */
export const mayAsk = Effect.fnUntraced(function*(id: AccountId, model: string) {
  const { account, provider } = yield* (yield* Accounts).now(id)
  if (!isKey(account)) return { _tag: "NotCounted" } as const
  const price = provider.prices?.[model]
  if (price === undefined) {
    return { _tag: "No", code: noPrice, says: `${provider.id} has no price for ${model}, so the monthly limit of ${id} could not be held` } as const
  }
  const { isReached, most, spent, until } = yield* keepMonth(account)
  return isReached
    ? { _tag: "Over", until, says: `${id} spent USD ${spent.toFixed(2)} of the ${most} of its month, until ${until}` } as const
    : { _tag: "Counted", key: account, price } as const
}, Effect.catch((error) => Effect.succeed({ _tag: "No", code: notCounted, says: `what the key spends could not be counted: ${error.message}` } as const)))

const usedOf = ({ cacheReadTokens = 0, cacheWriteTokens = 0, inputTokens, outputTokens }: TokenUsage): UsedNow =>
  ({ in: inputTokens, cached: cacheReadTokens, written: cacheWriteTokens, out: outputTokens })

export type RunWithAccounts = <A>(work: Effect.Effect<A, never, Accounts | MachineStore>) => Promise<A>

export interface Counting {
  readonly account: AccountId
  readonly model: string
  readonly run: RunWithAccounts
  readonly over: (until: Time) => void
  /** What the request used, with a plan too. The same that the month counts. */
  readonly used: (now: UsedNow) => void
  readonly warn: (text: string) => void
}

/** What was spent and could not be written yet. It goes with the next one. */
export class Spending {
  private readonly owed = new Map<AccountId, number>()

  async add(run: RunWithAccounts, key: Key, usd: number, warn: (text: string) => void, isSearch = false) {
    const all = usd + (this.owed.get(key.id) ?? 0)
    this.owed.delete(key.id)
    if (all === 0) return
    const error = await run(keepMonth(key, { usd: all, isSearch }).pipe(Effect.match({ onSuccess: () => undefined, onFailure: ({ message }) => message })))
    if (error === undefined) return
    this.owed.set(key.id, all + (this.owed.get(key.id) ?? 0))
    warn(`USD ${all.toFixed(4)} of ${key.id} were not counted yet: ${error}`)
  }

  /** The request of an account, when its month has room, and what it used and cost. */
  async *each({ account, model, over, run, used, warn }: Counting, ask: () => AsyncIterable<StreamChunk>): AsyncGenerator<StreamChunk, void> {
    const may = await run(mayAsk(account, model))
    if (may._tag === "Over" || may._tag === "No") {
      if (may._tag === "Over") over(may.until)
      yield { type: "finish", reason: { kind: "error", failure: { code: may._tag === "Over" ? monthIsReached : may.code, message: may.says } } }
      return
    }
    let usage: TokenUsage | undefined
    const count = async () => {
      if (usage === undefined) return
      const now = usedOf(usage)
      usage = undefined
      used(now)
      if (may._tag === "Counted") await this.add(run, may.key, costOfRequest(now, may.price), warn)
    }
    try {
      for await (const chunk of ask()) {
        if (chunk.type === "usage") usage = chunk.usage
        // Before its end is known, because the next request looks at the month
        if (chunk.type === "finish") await count()
        yield chunk
      }
    } finally {
      await count()
    }
  }
}
