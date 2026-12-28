import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { callProgram, owner } from "../core/tree/fixtures/call.ts"
import { layerShop, recordsOf, Shop, submitted } from "../core/tree/fixtures/shop.ts"
import type { ShopOptions } from "../core/tree/fixtures/shop.ts"
import { AccountId, Commit, Time, Uuid } from "../core/schema/ids.ts"
import { Address } from "../core/schema/address.ts"
import type { SessionRow } from "../core/schema/tables/index.ts"
import { Git, Processes } from "../core/services/platform.ts"
import { Store } from "../core/services/store.ts"
import { Workspaces } from "../core/services/workspaces.ts"
import { inOneMessage } from "../core/duties/state/in-one-message.ts"
import { raiseFlag } from "../core/duties/state/raise-flag.ts"
import cleanup from "./cleanup.ts"
import { oldConversations, oldRunLogs, oldTexts } from "./cleanup/files.ts"
import { agesAt } from "./cleanup/old.ts"
import { oldRefs, oldWorkspaces } from "./cleanup/work.ts"

const shopTest = (name: string, test: Effect.Effect<unknown, unknown, any>, options: ShopOptions = {}) =>
  it.live(name, () => Effect.asVoid(test.pipe(Effect.provide(layerShop({
    ...options,
    recordFiles: { ...recordsOf("ended"), ...recordsOf("going", { item: "WEB-002" }) }
  })))) as Effect.Effect<void, unknown>, 120_000)

const day = 86_400_000
const ago = (days: number) => Time.make(new Date(Date.now() - days * day).toISOString())
/** The project keeps ninety days. */
const old = ago(100)
const recent = ago(80)

const age = (path: string, at: string) => utimesSync(path, new Date(at), new Date(at))
const put = (path: string, at: string, text = "something") => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  age(path, at)
  age(dirname(path), at)
  return path
}

const run = (given: object = {}) => callProgram(cleanup, owner, given).pipe(Effect.provide(cleanup.layer))
const lines = (its: { readonly answers: ReadonlyArray<Record<string, any>> }) => its.answers.map(({ path, removed, what }) => ({ what, path, removed }))

const session = Effect.fnUntraced(function*(values: Partial<SessionRow>) {
  const row: SessionRow = {
    id: Uuid.make(randomUUID()), address: Address.make("general-cto"), role: "general-cto", change: null, account: AccountId.make("one"), model: "model-a",
    effort: "high", workspace: "its folder", wanted: "run", state: "ended", dsh_session: null, brief_path: null, brief_sha256: null, turn: 1, tokens: 0,
    last_seen_at: old, end_reason: null, ...values
  }
  yield* (yield* Store).transaction((tx) => tx.insert("session", row))
})
const ends = Effect.fnUntraced(function*(name: string, at: string) {
  yield* (yield* Store).transaction((tx) => tx.update("change", { name: name as never }, { state: "merged", ended_at: Time.make(at) }))
})
/** The clone of a change, with its commit saved. */
const workspaceOf = Effect.fnUntraced(function*(name: string, at: string) {
  const { base } = yield* Shop
  const folder = yield* (yield* Workspaces).make(name as never, Commit.make(base))
  age(folder, at)
  return folder
})
const closeRecord = Effect.fnUntraced(function*(name: string, at: string) {
  const { records } = yield* Shop
  const path = join(records, "changes", `${name}.md`)
  const text = readFileSync(path, "utf8").replace("outcome: open", `outcome: abandoned\nabandoned:\n  at: ${at}\n  by: general-cto\n  reason: no`)
  yield* (yield* Shop).commitRecords({ [`changes/${name}.md`]: text })
})

describe("cleanup", () => {
  shopTest("takes away the logs, the conversations and the texts that are old, and leaves what somebody uses", Effect.gen(function*() {
    const { project } = yield* Shop
    const store = yield* Store
    const inside = (...path: ReadonlyArray<string>) => join(project, ".mstack", ...path)
    const named = (at: string) => at.replaceAll(":", "-")
    const goes = [
      dirname(put(inside("bus-old", named(old), "log"), recent)),
      dirname(put(inside("state", "before", named(old), "state.db"), recent)),
      put(inside("logs", "checks", "one.log"), old),
      dirname(put(inside("host", "sessions", "a", "ended", "session.jsonl"), old)),
      put(inside("state", "texts", "a".repeat(64)), old),
      put(inside("state", `index-${randomUUID()}`), old),
      put(inside("host", `.wanted.${randomUUID()}.tmp`), old)
    ]
    const named_text = yield* store.keepText("what somebody said")
    age(inside("state", named_text.path), old)
    const stays = [
      dirname(put(inside("bus-old", named(recent), "log"), old)),
      put(inside("logs", "checks", "two.log"), recent),
      put(inside("logs", "dsh.log"), old),
      put(inside("logs", "checks", "running.log"), old),
      dirname(put(inside("host", "sessions", "a", "going", "session.jsonl"), old)),
      put(inside("state", "texts", "b".repeat(64)), recent),
      inside("state", named_text.path),
      put(inside("state", `index-${randomUUID()}`), new Date().toISOString())
    ]
    yield* session({ dsh_session: "ended" })
    yield* session({ dsh_session: "going", state: "idle" })
    yield* store.transaction((tx) =>
      Effect.andThen(
        tx.insert("flag", { id: Uuid.make(randomUUID()), subject: "x", text_path: named_text.path, text_sha256: named_text.sha256, state: "open", settled_by: null, at: old }),
        tx.insert("check_result", {
          tree_key: "c".repeat(64) as never, suite: "full", attempt: 1, asked_by: "supervisor" as never, state: "running", exit_code: null,
          log_path: inside("logs", "checks", "running.log"), seconds: null, started_at: old, ended_at: null
        })
      ))

    const would = yield* run({ dry_run: true })
    expect(would.code).toBe(0)
    expect(lines(would).map(({ path }) => path).sort()).toEqual([...goes].sort())
    expect(goes.filter((path) => !existsSync(path))).toEqual([])

    const did = yield* run()
    expect(did.code).toBe(0)
    expect(lines(did).every(({ removed }) => removed)).toBe(true)
    expect(goes.filter((path) => existsSync(path))).toEqual([])
    expect(stays.filter((path) => !existsSync(path))).toEqual([])
    expect((yield* run()).answers).toEqual([])
  }))

  shopTest("leaves the texts that an open flag names in its own, and takes them away when it is settled", Effect.gen(function*() {
    const { state } = yield* Shop
    const store = yield* Store
    const whole = yield* store.keepText(Array.from({ length: 3000 }, (_, at) => `line ${at} of what was said`).join("\n"))
    const patches = [yield* store.keepText("the patch that was reviewed"), yield* store.keepText("the patch that entered")]
    const cut = yield* inOneMessage(store, yield* store.readText(whole))
    expect(cut).toContain(whole.path)
    yield* raiseFlag(store, { facts: ["long"], subject: "going", text: cut })
    yield* raiseFlag(store, { facts: ["patches"], subject: "going", text: `Look at the two:\n${patches.map(({ path }) => `- kept in ${join(state, path)}`).join("\n")}` })
    const pointed = [whole, ...patches].map(({ path }) => join(state, path))
    const all = readdirSync(join(state, "texts")).map((name) => join(state, "texts", name))
    for (const path of all) age(path, old)
    expect((yield* run()).answers).toEqual([])
    expect(pointed.filter((path) => !existsSync(path))).toEqual([])
    yield* store.transaction((tx) => tx.update("flag", {}, { state: "settled", settled_by: Address.make("general-cto") }))
    yield* run()
    expect(pointed.filter((path) => existsSync(path))).toEqual([])
  }))

  shopTest("leaves the text that the message of a duty names, when it did not fit in it", Effect.gen(function*() {
    const { state } = yield* Shop
    const store = yield* Store
    const text = Array.from({ length: 3000 }, (_, at) => `line ${at} of what is owed`).join("\n")
    const cut = yield* inOneMessage(store, text)
    const whole = yield* store.keepText(text)
    const alone = yield* store.keepText("what nobody names")
    yield* store.transaction((tx) => tx.send({ kind: "duty", from: "supervisor", to: Address.make("general-cto"), subject: "going", body: { text: cut } }))
    for (const name of readdirSync(join(state, "texts"))) age(join(state, "texts", name), old)
    yield* run()
    expect([whole, alone].map(({ path }) => existsSync(join(state, path)))).toEqual([true, false])
  }))

  shopTest("leaves the log that a message names while nobody read it, or an open flag, and takes it away after that", Effect.gen(function*() {
    const { project } = yield* Shop
    const store = yield* Store
    const log = (name: string) => put(join(project, ".mstack", "logs", "checks", name), old)
    const [told, flagged, alone] = [log("told.log"), log("flagged.log"), log("alone.log")]
    yield* store.transaction((tx) => tx.send({
      kind: "checks.failed", from: "supervisor", to: Address.make("writer/going"), subject: "going", change: "going" as never,
      body: { commit: Commit.make("1".repeat(40)), suite: "full", tail: "it failed", log: told }
    }))
    yield* raiseFlag(store, { facts: ["log"], subject: "going", text: `Look at ${flagged}` })
    yield* run()
    expect([told, flagged, alone].map((path) => existsSync(path))).toEqual([true, true, false])
    const [sent] = yield* store.rows("outbox", { kind: "checks.failed" })
    const { address, body_path, body_sha256, from_address, kind, message, reply_to, subject, wakes } = sent!
    const arrives = (state: "given" | "done") => store.transaction((tx) => Effect.andThen(
      tx.update("outbox", {}, { posted_at: old, bus_id: "1" }),
      tx.put("inbox", { address, body_path, body_sha256, from_address, kind, message, reply_to, subject, wakes, state, attempts: 1, given_to: null, at: old } as never)
    ))
    yield* arrives("given")
    yield* run()
    expect(existsSync(told)).toBe(true)
    yield* arrives("done")
    yield* store.transaction((tx) => tx.update("flag", {}, { state: "settled", settled_by: Address.make("general-cto") }))
    yield* run()
    expect([told, flagged].map((path) => existsSync(path))).toEqual([false, false])
  }))

  shopTest("takes away nothing that somebody began to use since it was looked for", Effect.gen(function*() {
    const { base, project } = yield* Shop
    const store = yield* Store
    const git = yield* Git
    const ages = agesAt(Date.now(), 90)
    const inside = (...path: ReadonlyArray<string>) => join(project, ".mstack", ...path)
    yield* submitted("ended", { "ended.txt": "1" })
    yield* closeRecord("ended", old)
    yield* ends("ended", old)
    const folder = yield* workspaceOf("ended", old)
    const making = dirname(put(inside("workspaces", ".making-ended-12345678", "x"), old))
    const [runs, grows] = [put(inside("logs", "checks", "runs.log"), old), put(inside("logs", "checks", "grows.log"), old)]
    const conversation = dirname(put(inside("host", "sessions", "a", "again", "session.jsonl"), old))
    const text = yield* store.keepText("what somebody names later")
    age(inside("state", text.path), old)
    const commit = yield* git.commitTree(project, { tree: yield* git.treeOf(project, base), parents: [base] as never, message: "Saved", author: { name: "w", email: "w@w" } })
    const { stdout } = yield* (yield* Processes).run("git", ["-C", project, "commit-tree", "main^{tree}", "-p", "main", "-m", "Of long ago"], {
      env: { GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@b", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@b" }
    })
    for (const under of ["saves", "abandoned", "changes"]) yield* git.run(project, ["update-ref", `refs/mstack/${under}/ended`, stdout.trim()])

    const found = (yield* Effect.all([oldRunLogs, oldConversations, oldTexts, oldRefs, oldWorkspaces].map((find) => find(project, ages)))).flat()
    expect(found.map(({ path }) => path).sort()).toEqual(
      [folder, making, runs, grows, conversation, inside("state", text.path), "refs/mstack/abandoned/ended", "refs/mstack/changes/ended", "refs/mstack/saves/ended"].sort()
    )

    yield* session({ dsh_session: "again", state: "idle" })
    yield* store.transaction((tx) => Effect.all([
      tx.insert("flag", { id: Uuid.make(randomUUID()), subject: "x", text_path: text.path, text_sha256: text.sha256, state: "open", settled_by: null, at: old }),
      tx.insert("check_result", {
        tree_key: "c".repeat(64) as never, suite: "full", attempt: 1, asked_by: "supervisor" as never, state: "running", exit_code: null,
        log_path: runs, seconds: null, started_at: old, ended_at: null
      }),
      tx.update("change", { name: "ended" as never }, { state: "open", ended_at: null })
    ]))
    writeFileSync(grows, "more")
    writeFileSync(join(making, "more"), "it is being made")
    yield* git.run(project, ["update-ref", "refs/mstack/abandoned/ended", commit])
    const went = yield* Effect.forEach(found, ({ path, take }) => Effect.map(take, (removed) => ({ path, removed })))
    expect(went.filter(({ removed }) => removed)).toEqual([])
    for (const path of [folder, making, runs, grows, conversation, inside("state", text.path)]) expect(existsSync(path), path).toBe(true)
    const refs = new Set((yield* git.refs(project, "refs/mstack/")).map(({ ref }) => ref))
    for (const under of ["saves", "abandoned", "changes"]) expect(refs, under).toContain(`refs/mstack/${under}/ended`)
  }))

  shopTest("takes away the saved refs of what ended long ago, and none of an open change", Effect.gen(function*() {
    const { project } = yield* Shop
    const git = yield* Git
    const processes = yield* Processes
    yield* submitted("ended", { "ended.txt": "1" })
    yield* submitted("going", { "going.txt": "1" }, { item: "WEB-002" })
    const commitAt = Effect.fnUntraced(function*(at: string) {
      const { stdout } = yield* processes.run("git", ["-C", project, "commit-tree", "main^{tree}", "-p", "main", "-m", "Saved"], {
        env: { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@b", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@b" }
      })
      return stdout.trim()
    })
    const [before, after] = [yield* commitAt(old), yield* commitAt(recent)]
    const refs = {
      "changes/ended": before, "saves/ended": before, "abandoned/ended": before, "abandoned/late": after, "changes/going": before, "saves/going": before,
      "saves/_general-cto": before, "saves/_line-cto-web": before, "saves/_general-cto.before-going": before, "saves/_general-cto.before-ended": before
    }
    for (const [name, commit] of Object.entries(refs)) yield* git.run(project, ["update-ref", `refs/mstack/${name}`, commit])
    mkdirSync(join(project, ".mstack", "workspaces", "_general-cto"))
    const left = Effect.map(git.refs(project, "refs/mstack/"), (all) => all.map(({ ref }) => ref.slice("refs/mstack/".length)).sort())

    // It ended a moment ago, and its commit is of long before
    yield* closeRecord("ended", recent)
    yield* ends("ended", recent)
    yield* run()
    expect(yield* left).toEqual(["abandoned/ended", "abandoned/late", "changes/ended", "changes/going", "saves/_general-cto", "saves/_general-cto.before-ended", "saves/_general-cto.before-going", "saves/ended", "saves/going"])
    yield* ends("ended", old)
    yield* run()
    expect(yield* left).toEqual(["abandoned/late", "changes/going", "saves/_general-cto", "saves/_general-cto.before-going", "saves/going"])
  }))

  shopTest("saves what a closed workspace has with no commit, and then takes the folder away", Effect.gen(function*() {
    const { project } = yield* Shop
    yield* submitted("ended", { "ended.txt": "1" })
    yield* submitted("going", { "going.txt": "1" }, { item: "WEB-002" })
    const [ended, going] = [yield* workspaceOf("ended", old), yield* workspaceOf("going", old)]
    writeFileSync(join(ended, "half.txt"), "half")
    age(ended, old)
    yield* closeRecord("ended", old)
    yield* ends("ended", old)
    const making = join(project, ".mstack", "workspaces", ".making-ended-12345678")
    put(join(making, "x"), old)
    const did = yield* run()
    expect(lines(did).filter(({ what }) => what !== "saved ref")).toEqual([
      { what: "left halfway", path: making, removed: true },
      { what: "workspace", path: ended, removed: true }
    ])
    expect(readdirSync(join(project, ".mstack", "workspaces"))).toEqual(["going"])
    expect(existsSync(going)).toBe(true)
    expect(yield* (yield* Git).readFile(project, "refs/mstack/saves/ended", "half.txt")).toBe("half")
  }))

  shopTest("what cannot be saved stays, is a flag, and the exit code says it", Effect.gen(function*() {
    yield* submitted("ended", { "ended.txt": "1" })
    const ended = yield* workspaceOf("ended", old)
    yield* (yield* Processes).run("git", ["init", "--quiet", join(ended, "inner")])
    writeFileSync(join(ended, "inner", "work.txt"), "work of nowhere else")
    age(ended, old)
    yield* closeRecord("ended", old)
    yield* ends("ended", old)
    const did = yield* run()
    expect(did.code).toBe(1)
    const [left] = did.answers.filter(({ what }) => what === "workspace")
    expect(left).toMatchObject({ path: ended, removed: false })
    expect(left!["why_left"]).toContain("inner")
    expect(existsSync(join(ended, "inner", "work.txt"))).toBe(true)
    yield* run()
    expect(yield* (yield* Store).rows("flag", { subject: "cleanup" })).toHaveLength(1)
  }))
})
