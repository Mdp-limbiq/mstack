import type { Context as Cordis } from "@deepseek-ai/cordis"
import type { Agent } from "@deepseek-ai/dsh-agent"
import { CredentialProvider } from "@deepseek-ai/dsh-credentials"
import type { CredentialInfo, CredentialRef, ResolvedCredential } from "@deepseek-ai/dsh-credentials"
import { INVALID_CREDENTIAL_CODE, LlmError } from "@deepseek-ai/dsh-llm"
import type { GenerateOptions, LlmFailure, StreamChunk } from "@deepseek-ai/dsh-llm"
import z from "@deepseek-ai/schemastery"
import { Context, Effect, Layer, ManagedRuntime, Redacted } from "effect"
import { AsyncLocalStorage } from "node:async_hooks"
import { layerAccounts } from "../../core/accounts/service.ts"
import { Place } from "../../core/program/place.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { AccountId, Time } from "../../core/schema/ids.ts"
import type { Provider } from "../../core/schema/machine/index.ts"
import type { UsePurpose } from "../../core/schema/tables/index.ts"
import { monthIsReached } from "../../core/accounts/monthly.ts"
import type { Key, UsedNow } from "../../core/accounts/monthly.ts"
import { Accounts, Credentials } from "../../core/services/accounts.ts"
import type { Credential } from "../../core/services/accounts.ts"
import { layerMachineStore } from "../../core/state/index.ts"
import { layerSystem } from "../../platform/layer.ts"
import { MachineStore } from "../../core/services/store.ts"
import { noPrice, Spending } from "./keys.ts"
import { bearerOf, renewOf } from "./pi.ts"
import { isKeyName } from "./routes.ts"
import { spentCode } from "./spent.ts"
import { layerCredentials, SignInEnds } from "./store.ts"

// mstack's own provider of credentials, in the place of the one of dsh. A route asks for its key at each request, and
// what it gets is the one of the account of the session that asks. So an account changes with no restart, and one that
// was signed in after dsh started works.

export interface CredentialsConfig {
  /** `~/.mstack`. */
  readonly mstackHome: string
}

const nowhere = new Unavailable({ needs: "a project", says: "the accounts are of the computer" })

const layerOf = (mstackHome: string) => {
  const place = Layer.succeed(Place, {
    project: Effect.fail(nowhere),
    projects: Effect.succeed([]),
    controller: Effect.succeed(undefined),
    folder: mstackHome,
    mstackHome,
    env: {}
  })
  return layerAccounts.pipe(
    Layer.provideMerge(layerCredentials),
    Layer.provideMerge(layerMachineStore),
    Layer.provideMerge(Layer.mergeAll(place, layerSystem))
  )
}

/** That the account ended, in the words of its provider. */
export interface SpentNow {
  readonly code: string | null
  readonly resets_at: Time | null
}

/** What was used, and by which session of mstack. */
export interface Use {
  readonly session: string
  readonly purpose: UsePurpose
  readonly tokens: UsedNow
  readonly searches: number
}

/** With what a session asked its last time. The answer is about this, also when the account has another one by then. */
interface Asked {
  readonly account: AccountId
  readonly credential: Credential
}

const says401 = ({ code, status }: LlmFailure) => status === 401 || (status === undefined && code === "AUTH")

/** With no `#name`: dsh gives its services behind a proxy, and those cannot be read through one. */
export class MstackCredentials extends CredentialProvider {
  static readonly inject = ["agents", "llm"]
  static readonly Config = z.object({ mstackHome: z.string().required() })

  private readonly accounts = new Map<string, AccountId>()
  private readonly spent = new Map<string, SpentNow>()
  private readonly asked = new Map<string, Asked>()
  private readonly renewed = new WeakMap<Agent, string>()
  private readonly asking = new AsyncLocalStorage<{ readonly account: AccountId; readonly session: string | undefined }>()
  private readonly spending = new Spending()
  private readonly toTell = new Set<(use: Use) => void>()
  private readonly runtime: ManagedRuntime.ManagedRuntime<Accounts | Credentials | SignInEnds | MachineStore, Unavailable>
  private readonly dsh: Cordis

  constructor(ctx: Cordis, { mstackHome }: CredentialsConfig) {
    super(ctx)
    this.dsh = ctx
    this.runtime = ManagedRuntime.make(layerOf(mstackHome))
    ctx.effect(() => () => this.runtime.dispose())
    ctx.on("llm/stream", (options, next) => {
      const { sessionId } = options
      const agent = sessionId === undefined ? undefined : ctx.agents.get(sessionId)
      if (options.purpose === "compaction") {
        // dsh asks for the summary with no effort, and a request that is not like the others does not read the cache
        const effort = agent?.model.current()?.reasoningEffort
        if (effort !== undefined) options.reasoningEffort = effort
      }
      const account = sessionId === undefined ? undefined : this.accountOf(sessionId)
      return account === undefined ? next() : this.eachOf(account, sessionId, this.counted(account, options, next))
    })
    // A subagent is of nobody here, so nobody says that it is over
    ctx.on("agent/disposed", ({ agent }) => void this.asked.delete(agent.id))
    // Before the one of dsh, that would try again with an account that ended
    ctx.on("agent/request-error", ({ agent, failure, step, turn }, next) => this.onError(agent, failure, `${turn}/${step}`, next), { prepend: true })
  }

  // ---------------------------------------------------------------- which account

  /** From its next request on. */
  use(session: string, account: AccountId): void {
    this.accounts.set(session, account)
    this.spent.delete(session)
  }
  forget(session: string): void {
    this.accounts.delete(session)
    this.asked.delete(session)
    this.spent.delete(session)
  }
  /** The session of mstack: itself, or the one that started this subagent. */
  private ownerOf(session: string): string | undefined {
    if (this.accounts.has(session)) return session
    const parent = this.dsh.agents.get(session as Agent["id"])?.session.header.parentSession
    return parent === undefined ? undefined : this.ownerOf(parent)
  }
  /** A subagent uses the one of who started it. */
  accountOf(session: string): AccountId | undefined {
    const owner = this.ownerOf(session)
    return owner === undefined ? undefined : this.accounts.get(owner)
  }
  /** What dsh asks in here is asked for this account: whether it has a model. */
  within<A>(account: AccountId, work: () => A, session?: string): A {
    return this.asking.run({ account, session }, work)
  }
  async providerOf(account: AccountId): Promise<Provider> {
    return (await this.now(account)).provider
  }
  /** Of the last request of a session, until it has another account or another turn. */
  spentOf(session: string): SpentNow | undefined {
    return this.spent.get(session)
  }
  startsTurn(session: string): void {
    this.spent.delete(session)
  }

  /** For what mstack does here by itself. Only these: the place of this one is of the computer, and not of a project. */
  services() {
    return Effect.map(this.runtime.contextEffect, Context.pick(Accounts, Credentials, SignInEnds))
  }

  /** One thing with the accounts of the computer, for the search of the web. */
  run<A, E>(work: Effect.Effect<A, E, Accounts | Credentials | MachineStore>): Promise<A> {
    return this.runtime.runPromise(work)
  }
  paySearch(key: Key, usd: number): Promise<void> {
    return this.spending.add((work) => this.runtime.runPromise(work), key, usd, (text) => this.dsh.logger.warn(text), true)
  }

  // ---------------------------------------------------------------- what was used

  /** Each request and each search when it ends, by the session of mstack that it is of. Gives how to stop. */
  whenUsed(tell: (use: Use) => void): () => void {
    this.toTell.add(tell)
    return () => void this.toTell.delete(tell)
  }
  private tellUse(use: Use): void {
    for (const tell of this.toTell) tell(use)
  }
  /** Of who asked for the search: the session or one of its scouts. */
  searched(session: string, tokens: UsedNow, searches: number): void {
    const owner = this.ownerOf(session)
    if (owner !== undefined) this.tellUse({ session: owner, purpose: "search", tokens, searches })
  }

  private now(account: AccountId) {
    return this.runtime.runPromise(Effect.flatMap(Accounts, (accounts) => accounts.now(account)))
  }

  /** With a key that has a monthly limit, no request goes out when the month is over, and each one is counted. */
  private counted(account: AccountId, { model, purpose, sessionId }: Pick<GenerateOptions, "model" | "purpose" | "sessionId">, ask: () => AsyncIterable<StreamChunk>) {
    const { logger } = this.dsh
    // Now: when its request ends, a scout may be out of memory
    const owner = sessionId === undefined ? undefined : this.ownerOf(sessionId)
    const its = owner !== sessionId ? "scout" : purpose === "compaction" ? "summary" : "turn"
    return this.spending.each({
      account,
      model,
      run: (work) => this.runtime.runPromise(work),
      // Only a session of mstack: when a subagent ends, the next request of who started it is the one that says it
      over: (until) => void (sessionId !== undefined && this.accounts.has(sessionId) && this.spent.set(sessionId, { code: monthIsReached, resets_at: until })),
      used: (tokens) => void (owner !== undefined && this.tellUse({ session: owner, purpose: its, tokens, searches: 0 })),
      warn: (text) => logger.warn(text)
    }, ask)
  }

  /** The key is asked for inside the stream, and a stream runs in the surroundings of who asks for its next piece. */
  private async *eachOf<A>(account: AccountId, session: string | undefined, stream: AsyncIterable<A>): AsyncGenerator<A, void> {
    const pieces = this.within(account, () => stream[Symbol.asyncIterator](), session)
    try {
      while (true) {
        const piece = await this.within(account, () => pieces.next(), session)
        if (piece.done) return
        yield piece.value
      }
    } finally {
      await this.within(account, () => pieces.return?.(), session)
    }
  }

  // ---------------------------------------------------------------- when a request fails

  private async onError<A>(agent: Agent, failure: LlmFailure, step: string, next: () => Promise<A>): Promise<A | { readonly kind: "retry" } | undefined> {
    // mstack did not let it out, and asking again now would give the same
    if (failure.code === monthIsReached || failure.code === noPrice) return undefined
    const now = this.accountOf(agent.id)
    if (now === undefined) return next()
    const asked = this.asked.get(agent.id)
    const account = asked?.account ?? now
    const provider = await this.now(account).then((one) => one.provider, () => undefined)
    if (provider === undefined) return next()
    const code = spentCode(provider, `${failure.code} ${failure.message}`)
    // The owner changed the account while it was asking, and this is about the one of before
    if (account !== now && (code !== undefined || says401(failure))) return { kind: "retry" }
    if (code !== undefined) {
      const wait = failure.providerRetryAfterMs
      this.spent.set(agent.id, { code, resets_at: wait === undefined ? null : Time.make(new Date(Date.now() + wait).toISOString()) })
      return undefined
    }
    if (asked !== undefined && says401(failure) && await this.isRenewed(agent, asked, provider, step)) return { kind: "retry" }
    return next()
  }

  /** Once for each step: a second one that is refused is not of its hour. */
  private async isRenewed(agent: Agent, { account, credential }: Asked, provider: Provider, step: string) {
    if (provider.sign_in === "key" || this.renewed.get(agent) === step) return false
    this.renewed.set(agent, step)
    return this.runtime.runPromise(
      Effect.gen(function*() {
        const { account: its } = yield* (yield* Accounts).now(account)
        yield* (yield* Credentials).refused(its, credential)
        return true
      }).pipe(Effect.orElseSucceed(() => false))
    )
  }

  // ---------------------------------------------------------------- what dsh asks of a provider of credentials

  async resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    const asking = this.asking.getStore()
    if (!isKeyName(ref) || asking === undefined) return undefined
    const { account, session } = asking
    if (session !== undefined) this.asked.delete(session)
    const { credential, provider } = await this.runtime.runPromise(
      Effect.gen(function*() {
        const { account: its, provider } = yield* (yield* Accounts).now(account)
        return { provider, credential: yield* (yield* Credentials).current(its, renewOf(provider)) }
      }).pipe(
        Effect.catchTag("Unavailable", (error) => Effect.fail(new LlmError(error.message, "TRANSPORT"))),
        Effect.catch((error) => Effect.fail(error instanceof LlmError ? error : new LlmError(error.message, INVALID_CREDENTIAL_CODE)))
      )
    )
    if (session !== undefined) this.asked.set(session, { account, credential })
    return { value: Redacted.value(bearerOf(provider, credential)), source: "mstack" }
  }
  describe(ref: CredentialRef): Promise<CredentialInfo> {
    return Promise.resolve({ configured: isKeyName(ref), writable: false })
  }

  // Nothing of dsh writes a key here: the owner does, with `mstack account add`

  private isReadOnly(): Promise<never> {
    return Promise.reject(new Error("the accounts of mstack are opened with `mstack account add`"))
  }
  set() {
    return this.isReadOnly()
  }
  unset() {
    return this.isReadOnly()
  }
  modifyRecord() {
    return this.isReadOnly()
  }
  deleteRecord() {
    return this.isReadOnly()
  }
  readRecord() {
    return Promise.resolve(undefined)
  }
  describeRecord() {
    return Promise.resolve({ configured: false, writable: false })
  }
  listRecords() {
    return Promise.resolve([])
  }
}

/** dsh has one provider of credentials, and in the profile of mstack it is this one. */
export const credentialsOf = (dsh: Cordis): MstackCredentials => {
  const { credentials } = dsh
  if (credentials instanceof MstackCredentials) return credentials
  throw new Error("the profile does not have mstack's provider of credentials")
}
