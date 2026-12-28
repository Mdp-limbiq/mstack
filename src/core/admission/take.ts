import { Effect, Exit, Schedule } from "effect"
import { randomInt, randomUUID } from "node:crypto"
import { Unavailable } from "../schema/errors.ts"
import { PortBase, Positive, Uuid } from "../schema/ids.ts"
import type { AccountId } from "../schema/ids.ts"
import type { MachineTables, Writes } from "../services/store.ts"
import { NotYet } from "../services/admission.ts"
import type { Admitted, Ask, AskOfServe, Rank } from "../services/admission.ts"
import type { ProcessId } from "../services/platform.ts"
import { MachineStore } from "../services/store.ts"
import type { Computer } from "./computer.ts"
import { holds } from "./fits.ts"
import type { Want } from "./fits.ts"
import type { FreeDead } from "./here.ts"
import { thisProcess, thisProject } from "./here.ts"
import { enter, keepTurn, leave, noteGot, readLine, removeOver, removeTurnsOf, timeAt, turnName, waitName } from "./line.ts"
import { budgetOf, limits } from "./rules.ts"
import { noteCheck, weightOf } from "./weight.ts"

/** Under the ones that a system gives by itself. */
const ports = { first: 20_000, groups: 1000 }
const allPorts = Array.from({ length: ports.groups }, (_, at) => ports.first + at * 10)
/** Any that no row has, and not always the first: something else may listen there, and `src/core` cannot look. */
const portsNotIn = Effect.fnUntraced(function*(taken: ReadonlySet<number>, wanted?: number | null) {
  if (wanted != null && !taken.has(wanted)) return PortBase.make(wanted)
  const left = allPorts.filter((base) => !taken.has(base))
  if (left.length === 0) return yield* new Unavailable({ needs: "ten free ports", says: `none of the ${ports.groups} groups from ${ports.first} is free` })
  return PortBase.make(left[randomInt(left.length)]!)
})

const rankOf = ({ order, unblocks }: Rank): Rank => ({ ...(unblocks !== undefined && { unblocks }), ...(order !== undefined && { order }) })

/** The first one that comes to a spent account after its hour has it for itself. The others wait to see how it goes. */
const tryAlone = 15 * 60_000

/** The hour until which a spent account is not tried, or whether this one is who tries it. */
const spentUntil = Effect.fnUntraced(function*(tx: Writes<MachineTables>, account: AccountId, now: number) {
  const row = yield* tx.row("account_state", { account, state: "spent" })
  const next = row?.next_try_at ?? row?.resets_at ?? null
  return { isSpent: row !== undefined, until: next !== null && Date.parse(next) > now ? next : undefined }
})

export const makeTake = (computer: Computer, freeDead: FreeDead) =>
  Effect.gen(function*() {
    const machine = yield* MachineStore
    const me = yield* thisProcess

    /** What it needs, read once: it stays the same while it waits. */
    const wantOf = Effect.fnUntraced(function*(ask: Ask) {
      const rules = yield* limits
      const one = { rules, promote_minutes: rules.promote_minutes, project: yield* thisProject, class: ask.class, account: null, runs: 0, ...rankOf(ask) }
      switch (ask.purpose) {
        case "session":
          return { ...one, purpose: ask.purpose, account: ask.account, weight: rules.session_mib }
        case "serve":
          return { ...one, purpose: ask.purpose, weight: yield* weightOf("serve", rules) }
        case "check":
          return { ...one, purpose: ask.purpose, weight: yield* weightOf("check", rules), runs: 1, ...(ask.quick && { quick: ask.quick }) }
      }
    }, Effect.mapError((error) => error._tag === "Unavailable" ? error : new Unavailable({ needs: "what the checks take", says: error.message })))
    type Needs = Effect.Success<ReturnType<typeof wantOf>>

    interface Entry {
      /** Its name in the line. */
      readonly asker: string
      /** Since when it asks. Without it, since the first time that this name was written. */
      readonly since?: number
    }

    /** One look, and the place if there is one, in one transaction. */
    const look = Effect.fnUntraced(function*(ask: Ask, needs: Needs, entry: Entry | undefined) {
      const { pid, startedAt } = yield* me
      yield* freeDead
      const memory = yield* computer.memory
      const load = yield* computer.load
      const beside = ask.purpose === "serve" ? yield* ask.beside ?? Effect.undefined : undefined
      const { account, project, purpose, rules } = needs
      const name = entry === undefined ? undefined : waitName(needs, entry.asker)
      return yield* machine.transaction((tx) =>
        Effect.gen(function*() {
          const now = Date.parse(tx.at)
          const spent = account === null ? undefined : yield* spentUntil(tx, account, now)
          // It is of the quota, that nobody frees: it does not stand in the line
          if (spent?.until !== undefined) {
            return new NotYet({ waits_for: "account", says: `the account ${account} is spent, and it is tried again at ${spent.until}` })
          }
          const line = yield* readLine(tx, now)
          yield* removeOver(tx, line)
          const since = timeAt(entry?.since ?? now)
          const known = line.waiting.find((one) => one.name === name)
          const want: Want = { ...needs, since: known?.since ?? since, ...(beside !== undefined && { beside }) }
          const state = account === null ? undefined : yield* tx.row("account_state", { account })
          const held = holds(line, want, name, { memory, load, account: state }, rules)
          if (held !== undefined) {
            if (name !== undefined) yield* enter(tx, line, name, {
              class: want.class, since: want.since, weight: want.weight, ...rankOf(want),
              budget: budgetOf(memory, rules), promote_minutes: rules.promote_minutes,
              ...(want.beside !== undefined && { beside: want.beside }), ...held
            }, rules)
            return new NotYet(held)
          }

          // A run that takes more than one place has a row for each, and the ports are of the first
          const rows = Array.from({ length: Math.max(1, want.runs) }, () => Uuid.make(randomUUID()))
          const taken = new Set(line.slots.flatMap(({ port_base }) => port_base ?? []))
          const port_base = purpose === "session" ? null : yield* portsNotIn(taken, ask.purpose === "serve" ? ask.before : undefined)
          for (const [index, id] of rows.entries()) {
            const weight = Positive.make(Math.ceil(want.weight / rows.length))
            yield* tx.insert("slot", { id, project, purpose, weight, port_base: index === 0 ? port_base : null, pid, pid_started_at: startedAt, at: tx.at })
          }
          if (account !== null) {
            yield* keepTurn(tx, now, turnName(account, rows[0]!), false)
            if (spent?.isSpent === true) yield* tx.update("account_state", { account }, { next_try_at: timeAt(now + tryAlone) })
          }
          yield* noteGot(tx, line, want)
          if (name !== undefined) yield* leave(tx, line, name)
          return { port_base, rows }
        })
      )
    })

    const free = (rows: ReadonlyArray<Uuid>) =>
      machine.transaction((tx) =>
        Effect.gen(function*() {
          const line = yield* readLine(tx, Date.parse(tx.at))
          yield* removeTurnsOf(tx, line, new Set(rows))
          yield* tx.remove("slot", { id: { in: rows } })
        })
      ).pipe(
        // Nobody else frees the place of a process that goes on for weeks
        Effect.retry({ times: 3, schedule: Schedule.spaced("1 second") }),
        Effect.catch((error) => Effect.logError(`a place was not given back, and it is taken until this process ends: ${error.message}`))
      )

    /** Something that is not of mstack may listen there. */
    const movePorts = Effect.fnUntraced(function*(id: Uuid, first: typeof PortBase.Type, areFree: NonNullable<AskOfServe["areFree"]>) {
      const busy = new Set<number>()
      let port_base = first
      while (!(yield* areFree(port_base))) {
        busy.add(port_base)
        port_base = yield* machine.transaction((tx) =>
          Effect.gen(function*() {
            const next = yield* portsNotIn(new Set([...busy, ...(yield* tx.rows("slot")).flatMap((row) => row.port_base ?? [])]))
            yield* tx.update("slot", { id }, { port_base: next })
            return next
          })
        )
      }
      return port_base
    })

    /** The place, until the scope closes. */
    const takeAs = Effect.fnUntraced(function*(ask: Ask, needs: Needs, entry: Entry | undefined) {
      const used = { most: 0 }
      const { port_base, rows } = yield* Effect.acquireRelease(
        Effect.flatMap(look(ask, needs, entry), (found) => found instanceof NotYet ? Effect.fail(found) : Effect.succeed(found)),
        ({ rows: mine }, exit) =>
          Effect.gen(function*() {
            yield* free(mine)
            // One that was cut did not come to its most
            if (ask.purpose !== "check" || used.most === 0 || Exit.hasInterrupts(exit)) return
            yield* noteCheck(needs.project, used.most).pipe(
              Effect.catch((error) => Effect.logWarning(`what a run of the checks took was not written: ${error.message}`))
            )
          })
      )
      const [first] = rows
      return {
        port_base: port_base !== null && ask.purpose === "serve" && ask.areFree !== undefined ? yield* movePorts(first!, port_base, ask.areFree) : port_base,
        used: (bytes) => Effect.sync(() => void (used.most = Math.max(used.most, bytes))),
        give: ({ pid, startedAt }: ProcessId) =>
          Effect.asVoid(machine.transaction((tx) => tx.update("slot", { id: { in: rows } }, { pid, pid_started_at: startedAt })))
      } satisfies Admitted
    })

    const leaveLine = (name: string) =>
      Effect.ignore(machine.transaction((tx) => Effect.flatMap(readLine(tx, Date.parse(tx.at)), (line) => leave(tx, line, name))))

    return { wantOf, takeAs, leaveLine }
  })
export type Take = Effect.Success<ReturnType<typeof makeTake>>
