import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Address } from "../../src/core/schema/address.ts"
import { ChangeName, Slug, Uuid } from "../../src/core/schema/ids.ts"
import type { SubmissionRow } from "../../src/core/schema/tables/index.ts"
import { Records } from "../../src/core/services/records.ts"
import { Store } from "../../src/core/services/store.ts"
import { answers, itemFile, report, someItems } from "../../src/core/stages/fixtures/team.ts"
import { generalCto, owner, role, supervisor } from "../../src/core/tree/fixtures/call.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { defaultMstackYaml, makeWorld } from "../support/world.ts"
import type { World } from "../support/world.ts"
import { inWorld, makeCuts, triesAll } from "./cut.ts"

// Each program of the way of a change, killed before each thing that it writes: nothing is lost, and nothing is done twice.

const { quick: _, ...onlyFull } = { ...defaultMstackYaml.checks }

const begin = Effect.fnUntraced(function*() {
  const world = yield* makeWorld({ mstackYaml: { checks: onlyFull }, records: someItems })
  const cuts = makeCuts(world)
  return { world, ...cuts }
})
type Begun = Effect.Success<ReturnType<typeof begin>>

/** With all of them the longest takes a quarter of an hour on a busy computer. */
const most = triesAll ? 3_600_000 : 600_000

const cutTest = (name: string, test: Effect.Effect<unknown, unknown, any>) =>
  it.live(name, () => Effect.asVoid(test.pipe(Effect.scoped, Effect.provide(layerSystem))) as Effect.Effect<void, unknown>, most)

const isMissing = <A>(row: Effect.Effect<A | undefined, unknown, any>) => Effect.map(row, (one) => one === undefined)
const row = (...all: Parameters<Store["Service"]["row"]>) => Effect.flatMap(Store, (store) => store.row(...all))

const session = (world: World, address: string, change: string | null) =>
  inWorld(world, Effect.gen(function*() {
    const id = Uuid.make(randomUUID())
    const which = address.split("/")[0]!
    yield* (yield* Store).transaction((tx) => tx.insert("session", {
      id, address: Address.make(address), role: which, change, account: "one", model: which === "reviewer" ? "model-b" : "model-a", effort: "high",
      workspace: join(world.project, ".mstack", "workspaces", change ?? `_${address}`), wanted: "run", state: "busy", dsh_session: null, brief_path: null,
      brief_sha256: null, turn: 1, tokens: 0, last_seen_at: "2026-12-22T10:00:00.000Z", end_reason: null
    } as never))
    return role(which as "writer", address, { session: id, ...(change === null ? {} : { change }) })
  }))

const lineCto = role("line-cto", "line-cto/web")
const open = (name: string, item: string) => ({ program: "open", caller: lineCto, given: { name, item, kind: "fix" } })
const commitIn = ({ git, world }: Begun, name: string, path: string) => {
  const folder = join(world.project, ".mstack", "workspaces", name)
  writeFileSync(join(folder, path), "ok\n")
  git(folder, "add", "--all")
  git(folder, "commit", "--quiet", "-m", `Add ${path}`)
}

cutTest("open, submit, review and merge", Effect.gen(function*() {
  const all = yield* begin()
  const { everyStep, world } = all
  const change = ChangeName.make("first")
  const opened = yield* everyStep(open("first", "WEB-001"), { again: isMissing(row("change", { name: change })) })
  expect(opened.wrong).toEqual([])
  expect(opened.steps.length).toBeGreaterThan(5)

  commitIn(all, "first", "first.txt")
  const writer = yield* session(world, "writer/first", "first")
  const submitted = yield* everyStep({ program: "submit", caller: writer, given: report }, { again: isMissing(row("submission", { change })) })
  expect(submitted.wrong).toEqual([])

  const reviewer = yield* session(world, "reviewer/first", "first")
  const commit = yield* inWorld(world, Effect.gen(function*() {
    const store = yield* Store
    const last = (yield* store.row("submission", { change }))!
    yield* store.transaction((tx) => tx.insert("review", {
      id: Uuid.make(randomUUID()), subject_kind: "change", subject: Slug.make("first"), submission: last.number, architecture_rev: null, mode: null, point: null, round: 1 as never, scope: "full",
      session: Uuid.make((reviewer as { readonly session: string }).session), state: "running", text_path: null, text_sha256: null, at: tx.at
    }))
    return last.commit
  }))
  const reviewed = yield* everyStep({ program: "review", caller: reviewer, given: { verdict: "pass", commit, answers } }, { again: isMissing(row("review", { state: "passed" })) })
  expect(reviewed.wrong).toEqual([])

  const checked = yield* everyStep({ program: "check", caller: supervisor, given: { commit, suite: "full" } }, { again: Effect.succeed(true) })
  expect(checked.wrong).toEqual([])

  expect(yield* inWorld(world, row("approval", { change }))).toBeUndefined()
  // The supervisor ends them. While one is in a turn its folder stays, and a kill cuts the turn
  yield* inWorld(world, Effect.flatMap(Store, (store) => store.transaction((tx) => tx.update("session", {}, { state: "ended" }))))
  const merged = yield* everyStep({ program: "merge", caller: supervisor, given: { run: true } }, {
    again: Effect.succeed(true),
    // Once it is merged nobody waits for its folder, and what was not closed goes with `cleanup`
    without: ["workspaces", "refs"]
  })
  expect(merged.wrong).toEqual([])
  expect(merged.steps.length).toBeGreaterThan(5)
  const queue = merged.steps.indexOf("insert approval")
  const notice = merged.steps.indexOf("insert outbox", queue + 1)
  expect(queue).toBeGreaterThanOrEqual(0)
  expect(notice).toBeGreaterThan(queue)
  expect(merged.steps.slice(queue, notice)).not.toContain("commit")
  yield* inWorld(world, Effect.gen(function*() {
    const store = yield* Store
    expect(yield* store.rows("approval")).toMatchObject([{ change, commit, by: "supervisor" }])
    expect(yield* store.rows("event", { kind: "change.approved" })).toHaveLength(1)
    expect(yield* store.rows("outbox", { kind: "happened" })).toMatchObject([{ subject: change, address: "line-cto/web", wakes: "no" }])
    expect(yield* store.rows("outbox", { kind: "change.merged" })).toHaveLength(1)
  }))
}))

cutTest("direct", Effect.gen(function*() {
  const all = yield* begin()
  const { everyStep, run, world } = all
  const change = ChangeName.make("first")
  run(open("first", "WEB-001"))
  commitIn(all, "first", "first.txt")
  run({ program: "submit", caller: yield* session(world, "writer/first", "first"), given: report })
  const { commit } = yield* inWorld(world, Effect.map(row("submission", { change }), (one) => one as SubmissionRow))
  run({ program: "check", caller: supervisor, given: { commit, suite: "full" } })
  const reviewer = yield* session(world, "reviewer/first", "first")
  yield* inWorld(world, Effect.flatMap(Store, (store) => store.transaction((tx) => tx.insert("review", {
    id: Uuid.make(randomUUID()), subject_kind: "change", subject: Slug.make("first"), submission: 1, architecture_rev: null, mode: null, point: null, round: 1 as never, scope: "full",
    session: Uuid.make((reviewer as { readonly session: string }).session), state: "running", text_path: null, text_sha256: null, at: tx.at
  }))))
  run({ program: "review", caller: reviewer, given: { verdict: "pass", commit, answers } })
  const directed = yield* everyStep({ program: "direct", caller: lineCto, given: { change: "first", text: "Do it in the parser" } }, {
    again: isMissing(row("direction", { change }))
  })
  expect(directed.wrong).toEqual([])
  expect(directed.steps.length).toBeGreaterThan(1)
}))

const owners = { _tag: "Controller", tool: "claude", chat: "chat-1" } as const
const question = {
  kind: "product",
  question: "¿Se termina el proyecto?",
  case: "Ya nadie lo usa.",
  options: [
    { key: "A", text: "Se termina", cost: "No cuesta dinero", recommended: true, sets: { retire: true } },
    { key: "B", text: "Sigue", cost: "No cuesta dinero" }
  ]
}
const firstOf = (said: string) => JSON.parse(said.trim().split("\n")[0]!) as Record<string, string>
const wantedFile = (world: World) => join(world.project, ".mstack", "host", "wanted")

cutTest("ask-owner, answer and retire", Effect.gen(function*() {
  const { everyStep, killedAt, run, start, world } = yield* begin()
  const asked = yield* everyStep({ program: "ask-owner", caller: generalCto, given: question }, {
    again: isMissing(Effect.map(Effect.flatMap(Records, (records) => records.list("decision")), ([one]) => one))
  })
  expect(asked.wrong).toEqual([])
  expect(asked.steps.length).toBeGreaterThan(1)

  const item = firstOf(run({ program: "inbox", caller: owners, given: {} }))
  run({ program: "inbox", caller: owners, given: { shown: item["mark"] } })
  const [decision] = yield* inWorld(world, Effect.flatMap(Records, (records) => records.list("decision")))
  const answered = yield* everyStep({ program: "answer", caller: owners, given: { decision: decision!.id, option: "A", words: "Eso" } }, {
    again: Effect.map(Effect.flatMap(Records, (records) => records.get("decision", decision!.id)), ({ value }) => value.header.state !== "answered")
  })
  expect(answered.wrong).toEqual([])
  expect(answered.steps.length).toBeGreaterThan(1)

  const retire = { program: "retire", caller: owner, given: {} }
  // Killed while it waits in its pause. Then a change is opened, and the next one is refused: the team is again at work
  expect(killedAt(retire, (step, before) => before.some((one) => /^rename .*\/host\/wanted$/.test(one)) && !step.includes("/host/wanted"))).toBe(true)
  expect(readFileSync(wantedFile(world), "utf8").trim()).toBe("pause")
  run(open("late", "WEB-001"))
  const refused = start(retire)
  expect(refused.code).not.toBe(0)
  expect(refused.says).toContain("open-change")
  expect(readFileSync(wantedFile(world), "utf8")).toBe("run\n")
  run({ program: "abandon", caller: lineCto, given: { change: "late", reason: "It does not pay" } })

  const retired = yield* everyStep(retire, { again: Effect.succeed(true) })
  expect(retired.wrong).toEqual([])
  expect(retired.steps.length).toBeGreaterThan(5)
  expect(readFileSync(wantedFile(world), "utf8")).toBe("stop\n")
}))

cutTest("abandon, with work that nobody committed, and open in the place of another one", Effect.gen(function*() {
  const all = yield* begin()
  const { everyStep, run, world } = all
  run(open("first", "WEB-001"))
  commitIn(all, "first", "first.txt")
  writeFileSync(join(world.project, ".mstack", "workspaces", "first", "half.txt"), "half\n")
  const instead = yield* everyStep({ ...open("second", "WEB-001"), given: { ...open("second", "WEB-001").given, replaces: "first" } }, {
    again: isMissing(row("change", { name: ChangeName.make("second") }))
  })
  expect(instead.wrong).toEqual([])
  commitIn(all, "second", "second.txt")
  writeFileSync(join(world.project, ".mstack", "workspaces", "second", "half.txt"), "half\n")
  const abandoned = yield* everyStep({ program: "abandon", caller: lineCto, given: { change: "second", reason: "It does not pay" } }, {
    again: isMissing(row("change", { name: ChangeName.make("second"), state: "abandoned" }))
  })
  expect(abandoned.wrong).toEqual([])
}))

cutTest("record put, send, and what the owner confirms", Effect.gen(function*() {
  const { everyStep, run, world } = yield* begin()
  const item = Object.values(itemFile({ id: "WEB-009" }))[0]!
  const put = yield* everyStep({ program: "record", word: "put", caller: generalCto, given: { kind: "backlog", id: "WEB-009", rev: 0, record: item } }, {
    again: isMissing(Effect.flatMap(Records, (records) => records.find("backlog", "WEB-009")))
  })
  expect(put.wrong).toEqual([])

  run(open("first", "WEB-001"))
  const sent = yield* everyStep({ program: "send", caller: lineCto, given: { address: "writer/first", text: "How is it?" } }, { again: Effect.succeed(true) })
  expect(sent.wrong).toEqual([])

  const [draft] = run({ program: "request", word: "draft", caller: owner, given: { text: "Que la factura salga bien." } }).trim().split("\n").map((line) => JSON.parse(line))
  const confirmed = yield* everyStep({ program: "request", word: "confirm", caller: owner, given: { id: draft.id, text: draft.hash } }, { again: Effect.succeed(true) })
  expect(confirmed.wrong).toEqual([])
  expect(world.project).toContain("project")
}))

cutTest("cleanup, rebuild", Effect.gen(function*() {
  const all = yield* begin()
  const { everyStep, git, run, world } = all
  const { project } = world
  run(open("first", "WEB-001"))
  commitIn(all, "first", "first.txt")
  run({ program: "abandon", caller: lineCto, given: { change: "first", reason: "It does not pay" } })
  run(open("second", "WEB-002"))
  commitIn(all, "second", "second.txt")
  run({ program: "submit", caller: yield* session(world, "writer/second", "second"), given: report })
  const old = new Date(Date.now() - 100 * 86_400_000)
  const put = (...path: ReadonlyArray<string>) => {
    const whole = join(project, ".mstack", ...path)
    mkdirSync(join(whole, ".."), { recursive: true })
    writeFileSync(whole, "x")
    utimesSync(whole, old, old)
    utimesSync(join(whole, ".."), old, old)
  }
  put("bus-old", old.toISOString().replaceAll(":", "-"), "log")
  put("logs", "checks", "one.log")
  put("state", "texts", "a".repeat(64))
  yield* inWorld(world, Effect.flatMap(Store, (store) => store.transaction((tx) => tx.update("change", { name: ChangeName.make("first") }, { ended_at: old.toISOString() as never }))))
  const dated = { ...world.env, GIT_COMMITTER_DATE: old.toISOString(), GIT_AUTHOR_DATE: old.toISOString() }
  const commit = execFileSync("git", ["-C", project, "commit-tree", "main^{tree}", "-m", "Saved"], { env: dated, encoding: "utf8" }).trim()
  git(project, "update-ref", "refs/mstack/abandoned/first", commit)
  const folder = join(project, ".mstack", "workspaces", "first")
  mkdirSync(folder, { recursive: true })
  utimesSync(folder, old, old)
  const cleaned = yield* everyStep({ program: "cleanup", caller: supervisor, given: {} }, { again: Effect.succeed(true) })
  expect(cleaned.wrong).toEqual([])
  expect(cleaned.steps.length).toBeGreaterThan(4)

  const rebuilt = yield* everyStep({ program: "rebuild", caller: owner, given: {} }, { again: Effect.succeed(true) })
  expect(rebuilt.wrong).toEqual([])
  // It is handed over once, wherever the ones before it were killed
  const handed = yield* inWorld(world, Effect.flatMap(Store, (store) => store.rows("submission")))
  expect(handed).toMatchObject([{ change: "second", number: 1 }])
}))
