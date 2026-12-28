import { Effect } from "effect"
import { join } from "node:path"
import { Files } from "../../src/core/services/platform.ts"
import { AccountId } from "../../src/core/schema/ids.ts"
import { Accounts, Credentials } from "../../src/core/services/accounts.ts"
import { wasRenewed } from "../../src/dsh/accounts/browser.ts"
import { renewOf } from "../../src/dsh/accounts/pi.ts"
import { layerComputer } from "../path/computer.ts"
import { least, measureCache } from "../path/cache.ts"
import type { DshOptions } from "../path/dsh.ts"
import { twoDsh } from "../path/two.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"

// The trials that need a real account. They work in projects of their own, and use
// the accounts of `home`, where the owner signed in only for this.

export interface Trial {
  readonly home: string
  readonly account: string
  readonly model: string
  readonly effort: string
  /** Of the night: how long nobody works. */
  readonly hours?: number
  /** Of the first change: the model of its reviewer, that is another one, and the most that it may last. */
  readonly reviewer?: string
  readonly minutes?: number
  /** For the test of this file. */
  readonly env?: DshOptions["env"]
}

const worldOf = (home: string) =>
  Effect.map(makeWorld({ inside: outsideTemporary }), (world) => ({ ...world, home, mstackHome: join(home, ".mstack") }))

const optionsOf = ({ account, effort, env, home, model }: Trial): DshOptions => ({
  providers: Effect.flatMap(Accounts, (accounts) => accounts.providers).pipe(Effect.orDie, Effect.provide(layerComputer(join(home, ".mstack")))),
  env: { ...env, MSTACK_TRY_ACCOUNT: account, MSTACK_TRY_MODEL: model, MSTACK_TRY_EFFORT: effort }
})

const percent = (part: number) => `${(part * 100).toFixed(1)}%`

export interface Result {
  readonly isGood: boolean
  readonly lines: ReadonlyArray<string>
}

export const tryCache = Effect.fnUntraced(function*(trial: Trial) {
  const world = yield* worldOf(trial.home)
  const { afterResume, inTwentyCalls, model, requests } = yield* measureCache(world, "", optionsOf(trial))
  return {
    isGood: inTwentyCalls >= least && afterResume >= least,
    lines: [
      "turn  not cached  from the cache  written in it  answer",
      ...requests.map(({ cached, fresh, output, turn, written }) => [turn, fresh, cached, written, output].join("  ")),
      `${model}, ${requests.length} requests`,
      `read from the cache in the twenty calls: ${percent(inTwentyCalls)}`,
      `read from the cache after the resume: ${percent(afterResume)}`,
      `it has to be ${percent(least)} or more in both`
    ]
  } satisfies Result
}, Effect.scoped)

/** What a trial does with the sign-in itself, outside of the two dsh. */
const signInOf = ({ account: id, home }: Trial) => {
  const inComputer = <A, E>(work: Effect.Effect<A, E, Accounts | Credentials>) => work.pipe(Effect.provide(layerComputer(join(home, ".mstack"))))
  const account = Effect.flatMap(Accounts, (accounts) => accounts.now(AccountId.make(id)))
  return {
    /** As if its provider had refused it. The next one that needs it has to renew it. */
    spoil: inComputer(Effect.gen(function*() {
      const credentials = yield* Credentials
      const { account: its, provider } = yield* account
      yield* credentials.refused(its, yield* credentials.current(its, renewOf(provider)))
    })),
    isThere: inComputer(Effect.gen(function*() {
      return yield* (yield* Credentials).isThere((yield* account).account)
    }))
  }
}

const areGood = (ends: ReadonlyArray<unknown>) =>
  ends.every((one) => Array.isArray(one) && one.every((end: { readonly _tag: string }) => end._tag === "Ended"))
const linesOf = (ends: ReadonlyArray<unknown>) => ends.map((one, at) => `project ${at + 1}: ${JSON.stringify(one)}`)

export const tryRenewal = Effect.fnUntraced(function*(trial: Trial) {
  const { heard, seen, tell } = yield* twoDsh([yield* worldOf(trial.home), yield* worldOf(trial.home)], "", optionsOf(trial))
  const signIn = signInOf(trial)
  yield* heard("opened")
  for (const turn of ["first", "second"]) {
    yield* signIn.spoil
    yield* tell(turn)
    yield* heard(`did-${turn}`)
  }
  const ends = yield* seen
  const isThere = yield* signIn.isThere
  return {
    isGood: areGood(ends) && isThere,
    lines: [
      ...linesOf(ends),
      `the sign-in ${isThere ? "is still good" : "is over"} after two renewals that both projects needed at once`
    ]
  } satisfies Result
}, Effect.scoped)

/**
 * Two projects work, nobody does for some hours, and they work again. Meanwhile each dsh keeps the sign-in alive, as it
 * does in a real project. `rest` is of the test of this file.
 */
export const tryNight = Effect.fnUntraced(function*(trial: Trial, rest?: Effect.Effect<void>) {
  const { hours = 8 } = trial
  const worlds = [yield* worldOf(trial.home), yield* worldOf(trial.home)] as const
  const { heard, linesWith, seen, tell } = yield* twoDsh(worlds, "", optionsOf(trial), "try-night.ts")
  yield* heard("opened")
  yield* tell("first")
  yield* heard("did-first")
  const before = (yield* linesWith(wasRenewed)).length
  yield* Effect.logInfo(`the two projects worked, and now nobody does for ${hours} hours`)
  yield* rest ?? Effect.sleep(`${hours} hours`)
  const renewals = (yield* linesWith(wasRenewed)).length - before
  // It is asked before the second turn, that would renew one whose time passed
  const survived = yield* signInOf(trial).isThere
  yield* tell("second")
  yield* heard("did-second")
  const ends = yield* seen
  const files = yield* Files
  const told = yield* Effect.forEach(worlds, ({ records }) =>
    Effect.gen(function*() {
      const folder = join(records, "notices")
      if ((yield* files.info(folder)) === undefined) return []
      return yield* Effect.forEach(yield* files.list(folder), (name) => files.read(join(folder, name)))
    }))
  // It is renewed before each hour ends. With less, the computer slept or was not connected, and it was another trial
  const isWhole = renewals >= Math.max(1, Math.floor(hours))
  return {
    isGood: areGood(ends) && survived && isWhole,
    lines: [
      ...linesOf(ends),
      ...told.flat().map((text) => `the owner was told:\n${text.trim()}`),
      `renewed ${renewals} times in ${hours} hours with nobody working${isWhole ? "" : ", and it had to be one for each hour at least"}`,
      `the sign-in ${survived ? "is still good" : "is over"} after the night`
    ]
  } satisfies Result
}, Effect.scoped)
