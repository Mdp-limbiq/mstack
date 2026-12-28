import type { Context as Cordis } from "@deepseek-ai/cordis"
import { expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { layerAdmissionAtRest } from "../../src/core/admission/fixtures/at-rest.ts"
import { writeCaller } from "../../src/core/program/caller.ts"
import type { InboxItem } from "../../src/core/program/contracts/inbox.ts"
import { Address } from "../../src/core/schema/address.ts"
import { dutyId, dutyMessageId } from "../../src/core/schema/duties.ts"
import type { DutyKind } from "../../src/core/schema/duties.ts"
import { ChangeName, Time } from "../../src/core/schema/ids.ts"
import type { Uuid } from "../../src/core/schema/ids.ts"
import { Goals, Jobs, Sessions } from "../../src/core/services/host.ts"
import type { SessionPlan } from "../../src/core/services/host.ts"
import { Processes } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { answers, report, someItems } from "../../src/core/stages/fixtures/team.ts"
import { role as callerOf, supervisor } from "../../src/core/tree/fixtures/call.ts"
import { Dsh } from "../../src/dsh/roles/dsh.ts"
import { layerAtWork } from "../../src/dsh/supervisor/at-work.ts"
import { layerAccounts } from "../../src/dsh/supervisor/fixtures/accounts.ts"
import { turnEnds } from "../../src/dsh/supervisor/fixtures/world.ts"
import { closeEnded } from "../../src/dsh/supervisor/close-ended.ts"
import { giveAll } from "../../src/dsh/supervisor/give.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { defaultMstackYaml, makeWorld } from "../support/world.ts"
import { makeCuts } from "./cut.ts"
import { layerOfTeam, placeOf } from "./layer.ts"

// Where the first run of 100 changes with kills stopped: nobody of the team did what was owed, and only the owner is left.
// The project, its store, its duties and the programs are the real ones, and so is what the supervisor does with a duty.
// Only dsh and the bus are stand-ins: a turn is what was said to a session, and it ends when the test says.

const main = join(import.meta.dirname, "../../src/main.ts")
const controller = Address.make("controller")
const lineCto = callerOf("line-cto", "line-cto/web")
const change = ChangeName.make("first")
const { quick: _, ...onlyFull } = defaultMstackYaml.checks

/** A dsh where any session opens. */
const standIn = () => {
  const plans = new Map<Uuid, SessionPlan>()
  const goals = new Set<Uuid>()
  const said: Array<{ readonly address: Address; readonly text: string }> = []
  const problems: Array<string> = []
  const layer = Layer.mergeAll(
    layerAtWork,
    layerAccounts,
    // Several have a turn at once, and the one of the queue has one place
    layerAdmissionAtRest,
    Layer.succeed(Dsh, { logger: { error: (text: string) => problems.push(text), warn: (text: string) => problems.push(text) } } as unknown as Cordis),
    Layer.mock(Jobs)({}),
    Layer.mock(Goals)({
      create: (session) => Effect.sync(() => void goals.add(session)),
      clear: (session) => Effect.sync(() => void goals.delete(session))
    }),
    Layer.mock(Sessions)({
      has: () => Effect.succeed(new Set<never>()),
      open: (plan) =>
        Effect.sync(() => {
          plans.set(plan.session, plan)
          return { dsh_session: plan.session, model: plan.model, effort: plan.effort, has: new Set<never>() }
        }),
      close: (session) => Effect.sync(() => void plans.delete(session)),
      look: (session) =>
        Effect.sync(() => plans.has(session) ? { session, idle: true, tokens: 0, last_event_at: Time.make(new Date().toISOString()), tool_running: false } : undefined),
      message: (session, words) =>
        Effect.sync(() => void said.push({ address: plans.get(session)!.address, text: typeof words === "string" ? words : words.map(({ text }) => text).join("\n\n") })),
      find: () => Effect.succeed(new Map()),
      forget: () => Effect.void,
      events: Stream.never
    })
  )
  return { goals, layer, problems, said }
}

/** The bus brings each message to who it is for. The ones of the owner's chat are read where they are written. */
const travels = Effect.gen(function*() {
  const store = yield* Store
  const arrived = new Set((yield* store.rows("inbox")).map(({ message }) => message))
  const left = (yield* store.rows("outbox", { address: { not: controller } })).filter(({ message }) => !arrived.has(message))
  yield* store.transaction((tx) =>
    Effect.forEach(left, ({ address, body_path, body_sha256, from_address, kind, message, reply_to, subject }) =>
      tx.insert("inbox", {
        message, address, kind, subject, from_address, reply_to, body_path, body_sha256, wakes: "yes", state: "waiting", given_to: null, attempts: 0, at: tx.at
      }), { discard: true }))
})
/** As the fiber `sessions` does it. */
const gives = Effect.andThen(closeEnded, giveAll)
const pass = Effect.andThen(travels, gives)

it.live("what the inbox tells the owner to answer gives a duty that nobody directed to who owes it, and its change goes on to the end", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ mstackYaml: { checks: onlyFull }, records: someItems })
    const { git, run } = makeCuts(world)
    const { goals, layer, problems, said } = standIn()
    yield* Effect.gen(function*() {
      const store = yield* Store
      const processes = yield* Processes

      /** As the chat of the owner runs it. */
      const mstack = (args: ReadonlyArray<string>, stdin?: string) =>
        processes.run(process.execPath, [main, ...args], {
          cwd: world.project,
          cleanEnv: true,
          env: { ...world.env, MSTACK_CALLER: writeCaller({ _tag: "Controller", tool: "claude", chat: "the-chat" })! },
          ...(stdin === undefined ? {} : { stdin })
        })

      /** Each turn that began, or the next round of a goal, ends well with nothing done. Gives whether there was any. */
      const nothingIsDone = Effect.gen(function*() {
        const open = yield* store.rows("session", { state: { not: "ended" } })
        const inTurn = open.filter(({ id, state }) => state === "busy" || goals.has(id))
        yield* Effect.forEach(inTurn, ({ address }) => turnEnds(address, { _tag: "Ended" }), { discard: true })
        return inTurn.length > 0
      })

      /** From a duty that nobody does to the turn of who owes it, by what the owner reads. Gives who that is, as its programs know it. */
      const ownerAnswers = Effect.fnUntraced(function*(kind: DutyKind, role: "writer" | "reviewer") {
        const address = Address.make(`${role}/${change}`)
        const duty = dutyId({ kind, subject: change, address })
        const withOwner = store.row("duty_state", { duty, passed_to: controller })
        // Three attempts each for the worker, the line CTO and the general CTO
        for (let step = 0; step < 20 && (yield* withOwner) === undefined; step += 1) {
          if (!(yield* nothingIsDone)) yield* pass
        }
        const passed = (yield* withOwner)!
        // The one that did nothing: its conversation goes on for a writer, and never for a reviewer
        const failed = (yield* store.row("session", { address }, { order: ["-turn"] }))!
        const messageAt = (attempt: number) => dutyMessageId({ duty, revision: passed.revision, given: 0, attempt })
        expect(yield* store.row("outbox", { message: messageAt(3) })).toMatchObject({ kind: "duty.escalated", address: "line-cto/web" })
        expect(yield* store.row("outbox", { message: messageAt(6) })).toMatchObject({ kind: "duty.escalated", address: "general-cto" })
        expect(yield* store.row("outbox", { message: messageAt(9) })).toMatchObject({ kind: "duty.escalated", address: controller })

        const inbox = yield* mstack(["inbox", "--json"])
        expect(inbox).toMatchObject({ exitCode: 0, stderr: "" })
        const items = inbox.stdout.trimEnd().split("\n").map((line) => JSON.parse(line) as typeof InboxItem.Type)
        const { next } = items.find(({ mark }) => mark.startsWith(`duty/${messageAt(9)}@`))!
        const [program, ...args] = next.split(" ")
        expect(program).toBe("mstack")
        const text = `Sigue con esto, por favor: ${role}.`
        expect(yield* mstack(args, `${text}\n`), `\`${next}\``).toMatchObject({ exitCode: 0, stderr: "" })

        expect(yield* store.row("duty_state", { duty, given: 1 })).toMatchObject({ attempt: 0, passed_to: null })
        // The duty is said in one pass, and given in the next one with what the owner said
        const before = said.length
        yield* gives
        yield* pass
        const told = said.slice(before).filter((one) => one.address === address).map((one) => one.text).join("\n")
        expect(told).toContain(text)
        const session = (yield* store.row("session", { address, state: "busy" }))!
        if (role === "writer") {
          expect(told).toContain(`duty from supervisor, about ${change}`)
          expect(session.id).toBe(failed.id)
        } else {
          expect(told).toMatch(new RegExp(`review.requested from writer/${change}[^]*directed:[^]*${text}`))
          expect(told).not.toContain("reply from controller")
          expect(session.id).not.toBe(failed.id)
          expect(yield* store.row("session", { id: failed.id })).toMatchObject({ state: "ended" })
          expect(yield* store.row("review", { session: failed.id })).toMatchObject({ state: "stopped" })
          expect(yield* store.row("review", { session: session.id })).toMatchObject({ state: "running" })
        }
        return { session, caller: callerOf(role, address, { session: session.id, change }) }
      })

      run({ program: "open", caller: lineCto, given: { name: change, item: "WEB-001", kind: "fix" } })
      const writer = yield* ownerAnswers("write", "writer")
      writeFileSync(join(writer.session.workspace, "first.txt"), "ok\n")
      git(writer.session.workspace, "add", "--all")
      git(writer.session.workspace, "commit", "--quiet", "-m", "Add first.txt")
      run({ program: "submit", caller: writer.caller, given: report })
      yield* turnEnds(writer.session.address, { _tag: "Ended" })
      const { commit } = (yield* store.row("submission", { change }))!
      run({ program: "check", caller: supervisor, given: { commit, suite: "full" } })

      const reviewer = yield* ownerAnswers("review", "reviewer")
      run({ program: "review", caller: reviewer.caller, given: { verdict: "pass", commit, answers } })
      expect(yield* store.row("review", { session: reviewer.session.id })).toMatchObject({ state: "passed" })
      yield* turnEnds(reviewer.session.address, { _tag: "Ended" })

      run({ program: "merge", caller: supervisor, given: { run: true } })
      expect(yield* store.row("change", { name: change })).toMatchObject({ state: "merged" })
      expect(git(world.project, "show", "main:first.txt")).toBe("ok")
      expect(problems).toEqual([])
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(layerOfTeam), Layer.provideMerge(placeOf(world)))))
  }).pipe(Effect.scoped, Effect.provide(layerSystem)), 300_000)
