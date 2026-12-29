import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Layer } from "effect"
import { chmodSync } from "node:fs"
import { architectureFile, at, base, changeFile } from "../guidance/fixtures/facturas.ts"
import { Address } from "../schema/address.ts"
import { Refused } from "../schema/errors.ts"
import { Files } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { Workspaces } from "../services/workspaces.ts"
import { startingRecords } from "../../../test/support/world.ts"
import open from "../../programs/open.ts"
import {
  abandons, approves, as, batchEnds, call, Computer, cto, itemFile, kindsOf, layerTeam, named, news, openChange, passes,
  refusal, runChecks, sessionOf, someItems, stageOf, submitted, write, writerOf
} from "./fixtures/team.ts"
import { finishCut, nameForItem } from "./index.ts"
import { ItemId, Uuid } from "../schema/ids.ts"

const web = Address.make("line-cto/web")
const documenter = Address.make("documenter")
const team = (options: Parameters<typeof layerTeam>[0] = {}) => layerTeam({ records: { files: someItems }, ...options })
const withFiles = (files: Readonly<Record<string, string>>, more: Parameters<typeof layerTeam>[0] = {}) =>
  layerTeam({ ...more, records: { ...more.records, files: { ...someItems, ...files } } })
const good = { "src/dates.txt": "one\n" }

const approving = Effect.fnUntraced(function*(name = "late") {
  yield* openChange(name)
  yield* write(name, good)
  yield* submitted(name)
  yield* passes(name)
  yield* runChecks(named(name), "full")
})
const merged = Effect.fnUntraced(function*(name = "late") {
  yield* approving(name)
  yield* approves(name)
  yield* batchEnds(name, "merged")
  // The rest of what `merge` writes
  const records = yield* Records
  const { value } = yield* records.get("change", name)
  const { base } = value.header.opened
  yield* records.write({
    message: "Merge it",
    by: "supervisor",
    records: [{
      kind: "change", id: name, rev: value.header.rev,
      value: { ...value, header: { ...value.header, outcome: "merged", merged: { at: value.header.opened.at, commit: base, reviewed_commit: base, rounds: 1, batch: null } } }
    }]
  })
  return base
})

describe("open", () => {
  it.effect("opens on a danger path with a decided architecture even with `--no-architecture`", () =>
    Effect.gen(function*() {
      yield* openChange("late", { touches: ["src/money/pay.ts"], no_architecture: true, why_no_architecture: "It is one word" })
      expect((yield* (yield* Records).get("change", "late")).value.header).toMatchObject({ architecture: "2026-12-23-dates", no_architecture: "It is one word" })
    }).pipe(Effect.provide(withFiles(
      architectureFile("2026-12-23-dates", { state: "decided", items: ["WEB-001"] }),
      { records: { mstackYaml: { danger: ["src/money/"] } } }
    ))))

  it.effect("keeps the reason for `--no-architecture` outside danger paths", () =>
    Effect.gen(function*() {
      yield* openChange("late", { touches: ["src/dates.txt"], no_architecture: true, why_no_architecture: "It is one word" })
      expect((yield* (yield* Records).get("change", "late")).value.header).toMatchObject({ architecture: null, no_architecture: "It is one word" })
    }).pipe(Effect.provide(team({ records: { files: someItems, mstackYaml: { danger: ["src/money/"] } } }))))

  it.effect("writes the record, the row, the event and the clone, and leaves no intent", () =>
    Effect.gen(function*() {
      const { workspace } = yield* openChange("late", { touches: ["./src/dates.txt"], goal: "Another goal" })
      const { value: { header } } = yield* (yield* Records).get("change", "late")
      const { base } = yield* Computer
      expect(header).toMatchObject({ item: "WEB-001", line: "web", kind: "fix", goal: "Another goal", left_out: "The date of the receipts", touches: ["src/dates.txt"], replaces: null, opened: { by: "general-cto", base }, outcome: "open" })
      const store = yield* Store
      expect(yield* store.row("change", { name: named("late") })).toMatchObject({ state: "open", writer: "writer/late", opened_base: base })
      expect((yield* store.rows("event", {}, { order: ["seq"] })).map(({ kind }) => kind)).toEqual(["change.opened", "change.assigned"])
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
      const { git } = yield* Computer
      expect(yield* git("-C", workspace, "rev-parse", "--abbrev-ref", "HEAD")).toBe("change/late")
      expect(yield* git("-C", workspace, "rev-parse", "HEAD")).toBe(base)
    }).pipe(Effect.provide(team())))

  it.effect("says which open changes touch the same, and whether waiting for one helps", () =>
    Effect.gen(function*() {
      yield* openChange("late", { touches: ["src/"] })
      const before = yield* openChange("other", { item: "WEB-002", touches: ["src/dates.txt"] })
      expect(before.overlaps).toEqual([{ change: "late", files: ["src/dates.txt"], after_helps: false }])
      yield* write("late", good)
      yield* submitted("late")
      const after = yield* openChange("third", { item: "WEB-003", touches: ["src/dates.txt"] })
      expect(after.overlaps).toEqual([{ change: "late", files: ["src/dates.txt"], after_helps: true }, { change: "other", files: ["src/dates.txt"], after_helps: false }])
      const last = yield* openChange("fourth", { item: "WEB-004", touches: ["src/dates.txt"], after: ["late"] })
      expect(last.overlaps[0]).toMatchObject({ change: "late", after_helps: false })
    }).pipe(Effect.provide(team())))

  it.effect("the supervisor opens a prepared item with its id, and its CTO gets a copy", () =>
    Effect.gen(function*() {
      const id = ItemId.make("WEB-001")
      expect(yield* nameForItem(id)).toBe("web-001")
      yield* call(open, { _tag: "Supervisor" }, { name: "web-001", item: "WEB-001", kind: "fix" })
      expect(yield* news("web-001")).toMatchObject([{ kind: "change.assigned", from: "supervisor", to: "writer/web-001", copy_to: "line-cto/web" }])
      expect(yield* nameForItem(id)).toBe("web-001-2")
    }).pipe(Effect.provide(team())))

  it.effect("the same request twice opens one and gives the same answer", () =>
    Effect.gen(function*() {
      const requestId = Uuid.make("00000000-0000-4000-8000-000000000001")
      const given = { name: "late", item: "WEB-001", kind: "fix" }
      const first = yield* as(cto, open, given, { requestId })
      expect(yield* as(cto, open, given, { requestId })).toEqual(first)
      expect(kindsOf(yield* news("late"))).toEqual(["change.assigned to writer/late"])
    }).pipe(Effect.provide(team())))
})

describe("open refuses", () => {
  it.effect("a name that was used: open, abandoned, or of the old system", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      expect(yield* refusal(openChange("late", { item: "WEB-002" }))).toBe("name-used")
      yield* abandons("late")
      expect(yield* refusal(openChange("late", { item: "WEB-002" }))).toBe("name-used")
      expect(yield* refusal(openChange("from-before", { item: "WEB-002" }))).toBe("name-used")
    }).pipe(Effect.provide(team({ world: { records: { "changes-v1.tsv": "name\titem\toutcome\tdate\tcommit\treason\nfrom-before\tWEB-9\tmerged\t2026-01-02\tabc\t\n" } } }))))

  it.effect("an item that is not there, is not open, or has a change", () =>
    Effect.gen(function*() {
      expect(yield* refusal(openChange("late", { item: "WEB-099" }))).toBe("no-such-item")
      for (const id of ["WEB-010", "WEB-011", "WEB-012", "WEB-013"]) expect(yield* refusal(openChange("late", { item: id }))).toBe("item-not-ready")
      yield* openChange("late")
      expect(yield* refusal(openChange("again"))).toBe("item-has-change")
      // What was refused left nothing
      expect((yield* (yield* Store).rows("change")).map(({ name }) => name)).toEqual(["late"])
      expect(yield* (yield* Store).rows("intent", { done_at: null })).toEqual([])
    }).pipe(Effect.provide(withFiles({
      ...itemFile({ id: "WEB-010", state: "done" }),
      ...itemFile({ id: "WEB-011", state: "dropped" }),
      ...itemFile({ id: "WEB-012", state: "proposed", request: null }),
      ...itemFile({ id: "WEB-013", state: "blocked", blocked_by: "the owner" })
    }))))

  it.effect("an empty field, and `--no-architecture` with no reason", () =>
    Effect.gen(function*() {
      expect(yield* refusal(openChange("late", { goal: " " }))).toBe("empty-field")
      expect(yield* refusal(openChange("late", { item: "WEB-010" }))).toBe("empty-field")
      expect(yield* refusal(openChange("late", { no_architecture: true }))).toBe("empty-field")
      expect(yield* refusal(as(documenter, open, { name: "pages", kind: "document" }))).toBe("empty-field")
    }).pipe(Effect.provide(withFiles(itemFile({ id: "WEB-010", opens: "cto", goal: undefined } as never)))))

  it.effect("and what is left out and the proof are said only by who knows them", () =>
    Effect.gen(function*() {
      yield* as(cto, open, { name: "pages", kind: "document", goal: "docs/use.md is right" })
      expect((yield* news("pages"))[0]!.body).toMatchObject({ goal: "docs/use.md is right" })
      expect((yield* (yield* Records).get("change", "pages")).value.header).not.toHaveProperty("proof")
    }).pipe(Effect.provide(team())))

  it.effect("danger with no architecture", () =>
    Effect.gen(function*() {
      const given = { touches: ["src/money/pay.ts"] }
      expect(yield* refusal(openChange("late", given))).toBe("architecture-due")
      expect(yield* Effect.flip(openChange("late", { ...given, no_architecture: true, why_no_architecture: "It is one word" }))).toMatchObject({
        rule: "architecture-due",
        satisfy: expect.stringMatching(/--no-architecture.*architecture_ask/)
      })
    }).pipe(Effect.provide(team({ records: { files: someItems, mstackYaml: { danger: ["src/money/"] } } }))))

  it.effect.each(["src//money/pay.ts", "src/./money/pay.ts", "**/pay.ts", "src/*/pay.ts"])("danger with no architecture, written as %s", (path) =>
    Effect.gen(function*() {
      expect(yield* refusal(openChange("late", { touches: [path] }))).toBe("architecture-due")
    }).pipe(Effect.provide(team({ records: { files: someItems, mstackYaml: { danger: ["src/money/"] } } }))))

  it.effect("the pipeline or the code of the infrastructure, with no architecture", () =>
    Effect.gen(function*() {
      expect(yield* refusal(openChange("late", { touches: [".pipeline/release.yml"] }))).toBe("architecture-due")
      yield* openChange("late", { touches: ["src/pay.ts"] })
    }).pipe(Effect.provide(team({ records: { files: someItems, mstackYaml: { danger_infrastructure: [".pipeline/"] } } }))))

  it.effect("a text that does not fit in the message of its writer, and one record that is refused leaves nothing", () =>
    Effect.gen(function*() {
      const store = yield* Store
      expect(yield* refusal(openChange("late", { goal: "x".repeat(9000) }))).toBe("message-too-long")
      yield* openChange("old")
      const records = yield* Records
      const broken = { ...records, write: () => Effect.fail(new Refused({ rule: "broken", says: "it is not valid", satisfy: "Repair it" })) }
      const opens = (name: string, given: Readonly<Record<string, unknown>>) => refusal(openChange(name, given)).pipe(Effect.provideService(Records, broken))
      expect(yield* opens("late", { item: "WEB-002" })).toBe("broken")
      expect(yield* opens("new", { replaces: "old" })).toBe("broken")
      expect((yield* store.rows("change")).map(({ ended_at, name, state }) => [name, state, ended_at])).toEqual([["old", "open", null]])
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
      expect(yield* openChange("late", { item: "WEB-002" })).toMatchObject({ change: "late" })
    }).pipe(Effect.provide(team())))

  it.effect("more than the owner's limit", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      expect(yield* refusal(openChange("other", { item: "WEB-002" }))).toBe("too-many-open")
    }).pipe(Effect.provide(withFiles({ "project.yaml": startingRecords({ limits: { open_changes: 1 } })["project.yaml"]! }))))

  it.effect("another line", () =>
    Effect.gen(function*() {
      expect(yield* refusal(as(web, open, { name: "late", item: "WEB-001", kind: "fix" }))).toEqual({ did: expect.anything() })
      expect(yield* refusal(as(web, open, { name: "other", item: "API-001", kind: "fix" }))).toBe("not-your-line")
      expect(yield* refusal(openChange("other", { item: "API-001" }))).toMatchObject({ did: { change: "other" } })
    }).pipe(Effect.provide(withFiles({ "project.yaml": startingRecords({ lines: ["web", "api"] })["project.yaml"]!, ...itemFile({ id: "API-001", line: "api" }) }))))

  it.effect("an `--after` that was never a change, and a key", () =>
    Effect.gen(function*() {
      expect(yield* refusal(openChange("late", { after: ["nobody"] }))).toBe("no-such-change")
      expect(yield* refusal(openChange("late", { goal: `Use ghp_${"a1B2".repeat(9)}` }))).toBe("no-key")
      expect(yield* (yield* Store).rows("change")).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("what does not go together", () =>
    Effect.gen(function*() {
      const misused = Effect.fnUntraced(function*(given: Readonly<Record<string, unknown>>, by = cto) {
        expect(yield* refusal(as(by, open, { name: "late", ...given }))).toMatchObject({ _tag: "Misused" })
      })
      yield* misused({ kind: "fix" })
      expect(yield* as(cto, open, { name: "any", item: "WEB-002" })).toMatchObject({ change: "any" })
      yield* misused({ kind: "document", item: "WEB-001" })
      yield* misused({ item: "WEB-001", kind: "fix", touches: ["../outside"] })
      yield* misused({ item: "WEB-001", kind: "fix", after: ["Not A Name"] })
      yield* misused({ undo: "a", replaces: "b" })
    }).pipe(Effect.provide(team())))
})

describe("open with overlaps that do not fit in the message", () => {
  it.effect("opens it, and its writer is told what fits and where the rest is", () =>
    Effect.gen(function*() {
      const touches = Array.from({ length: 40 }, (_, at) => `src/generated/snapshots/part-${at}.snapshot.txt`)
      for (const at of [1, 2, 3, 4]) yield* openChange(`c-${at}`, { item: `WEB-00${at}`, touches })
      const { overlaps } = yield* openChange("c-5", { item: "WEB-005", touches })
      expect(overlaps.map(({ files }: any) => files.length)).toEqual([40, 40, 40, 40])
      expect(yield* stageOf("c-5")).toBe("writing")
      const [assigned] = yield* news("c-5")
      expect(assigned!.body.goal).toBe("An invoice keeps its date")
      expect(assigned!.body.overlaps[0].files.at(-1)).toContain("record get change")
    }).pipe(Effect.provide(team())))

  it.effect("also when its own texts leave no place for them", () =>
    Effect.gen(function*() {
      const touches = Array.from({ length: 40 }, (_, at) => `src/part-${at}.txt`)
      yield* openChange("one", { touches })
      const goal = "x".repeat(7650)
      yield* openChange("two", { item: "WEB-002", touches, goal })
      const [assigned] = yield* news("two")
      expect(assigned!.body.goal).toBe(goal)
    }).pipe(Effect.provide(team())))
})

describe("open --self", () => {
  it.effect("starts from the base when the folder has edits that git would write over, and says where they are", () =>
    Effect.gen(function*() {
      const workspaces = yield* Workspaces
      const files = yield* Files
      const folder = yield* workspaces.bringUpToDate(cto)
      yield* files.write(`${folder}/src/dates.txt`, "my edit\n")
      yield* files.write(`${folder}/junk.txt`, "junk\n")
      const { commit, git } = yield* Computer
      const base = yield* commit({ "src/dates.txt": "another\n" })
      const { lines } = yield* openChange("small", { self: true })
      expect(yield* workspaces.look(folder)).toEqual({ folder, head: base, uncommitted: [] })
      const ref = "refs/mstack/saves/_general-cto.before-small"
      expect(lines.join()).toContain(ref)
      expect(yield* git("show", `${ref}:src/dates.txt`)).toBe("my edit")
      expect(yield* git("show", `${ref}:junk.txt`)).toBe("junk")
      // What it says to do brings it
      yield* git("-C", folder, "fetch", "--quiet", "origin", ref)
      expect(yield* git("-C", folder, "show", "FETCH_HEAD:junk.txt")).toBe("junk")
    }).pipe(Effect.provide(team())))

  it.effect("sets the edits aside also when the role had made that branch itself", () =>
    Effect.gen(function*() {
      const workspaces = yield* Workspaces
      const files = yield* Files
      const { commit, git } = yield* Computer
      const folder = yield* workspaces.bringUpToDate(cto)
      yield* git("-C", folder, "branch", "change/small")
      const its = yield* git("-C", folder, "rev-parse", "HEAD")
      yield* commit({ "src/dates.txt": "another\n" })
      yield* workspaces.bringUpToDate(cto)
      yield* files.write(`${folder}/src/dates.txt`, "my edit\n")
      const { lines } = yield* openChange("small", { self: true })
      expect(yield* workspaces.look(folder)).toEqual({ folder, head: its, uncommitted: [] })
      expect(yield* git("-C", folder, "rev-parse", "--abbrev-ref", "HEAD")).toBe("change/small")
      const ref = "refs/mstack/saves/_general-cto.before-small"
      expect(lines.join()).toContain(ref)
      expect(yield* git("show", `${ref}:src/dates.txt`)).toBe("my edit")
    }).pipe(Effect.provide(team())))

  it.effect("names a repository inside the folder, that no save has", () =>
    Effect.gen(function*() {
      const workspaces = yield* Workspaces
      const { base, git } = yield* Computer
      const folder = yield* workspaces.bringUpToDate(cto)
      yield* (yield* Files).write(`${folder}/inner/a.txt`, "a\n")
      yield* (yield* Files).write(`${folder}/junk.txt`, "junk\n")
      yield* git("init", "--quiet", `${folder}/inner`)
      const { lines } = yield* openChange("small", { self: true })
      expect(lines.join()).toContain("No save has inner/")
      expect(yield* git("show", "refs/mstack/saves/_general-cto.before-small:junk.txt")).toBe("junk")
      expect(yield* workspaces.look(folder)).toEqual({ folder, head: base, uncommitted: ["inner/"] })
    }).pipe(Effect.provide(team())))

  it.effect("two at once: the second is refused before it touches the folder", () =>
    Effect.gen(function*() {
      yield* sessionOf(cto)
      const workspaces = yield* Workspaces
      const context = yield* Effect.context<Layer.Success<ReturnType<typeof team>>>()
      let second: unknown
      const hooked = {
        ...workspaces,
        bringUpToDate: (one: Address) =>
          refusal(openChange("two", { item: "WEB-003", self: true })).pipe(
            Effect.provide(context),
            Effect.tap((ended) => Effect.sync(() => void (second = ended))),
            Effect.andThen(workspaces.bringUpToDate(one))
          )
      }
      expect(yield* openChange("one", { item: "WEB-002", self: true }).pipe(Effect.provideService(Workspaces, hooked))).toMatchObject({ change: "one" })
      expect(second).toBe("one-at-a-time")
      expect((yield* (yield* Store).rows("change")).map(({ name }) => name)).toEqual(["one"])
    }).pipe(Effect.provide(team())))

  it.effect("writes nothing when what is in the folder cannot be saved", () =>
    Effect.gen(function*() {
      const folder = yield* (yield* Workspaces).bringUpToDate(cto)
      const closed = `${folder}/closed.txt`
      yield* (yield* Files).write(closed, "mine\n")
      chmodSync(closed, 0o000)
      expect(yield* refusal(openChange("small", { self: true }))).toMatchObject({ _tag: "Unavailable" })
      const store = yield* Store
      expect(yield* store.rows("change")).toEqual([])
      expect(yield* store.rows("intent")).toEqual([])
      chmodSync(closed, 0o600)
      expect(yield* openChange("small", { self: true })).toMatchObject({ change: "small" })
    }).pipe(Effect.provide(team())))

  it.effect("writes nothing when the folder cannot be read", () =>
    Effect.gen(function*() {
      const folder = yield* (yield* Workspaces).bringUpToDate(cto)
      yield* (yield* Files).remove(`${folder}/.git/HEAD`)
      expect(yield* refusal(openChange("small", { self: true }))).toMatchObject({ _tag: "Unavailable" })
      const store = yield* Store
      expect(yield* store.rows("change")).toEqual([])
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
      expect(yield* (yield* Records).find("change", "small")).toBeUndefined()
    }).pipe(Effect.provide(team())))

  it.effect("a folder that comes back has the work of this change, and not a save of before it", () =>
    Effect.gen(function*() {
      const workspaces = yield* Workspaces
      const { workspace: folder } = yield* openChange("one", { self: true })
      yield* write("one", good, cto)
      yield* workspaces.save("_general-cto", folder)
      yield* abandons("one")
      yield* openChange("two", { item: "WEB-002", self: true })
      yield* (yield* Files).remove(folder)
      yield* workspaces.repair
      expect((yield* workspaces.look(folder)).head).toBe((yield* Computer).base)
    }).pipe(Effect.provide(team())))

  it.effect("the caller writes it in its own folder, and nobody is told", () =>
    Effect.gen(function*() {
      const { workspace, writer } = yield* as(web, open, { name: "small", item: "WEB-001", kind: "fix", self: true })
      expect(writer).toBe(web)
      expect(workspace).toBe((yield* Workspaces).folderOf(web))
      const { git } = yield* Computer
      expect(yield* git("-C", workspace, "rev-parse", "--abbrev-ref", "HEAD")).toBe("change/small")
      expect(yield* news("small")).toEqual([])
      yield* write("small", good, web)
      expect(yield* submitted("small", {}, web)).toMatchObject({ change: "small", checks: "passed" })
      // It is its own CTO, so there is no copy
      expect(yield* news("small")).toMatchObject([{ kind: "review.requested", from: web, copy_to: null }])
    }).pipe(Effect.provide(team())))

  it.effect("also while one is ready for the queue, and is refused when it writes another", () =>
    Effect.gen(function*() {
      yield* approving()
      yield* openChange("small", { item: "WEB-002", self: true })
      expect(yield* refusal(openChange("other", { item: "WEB-003", self: true }))).toBe("one-at-a-time")
    }).pipe(Effect.provide(team())))

  it.effect("the documenter opens only documents, always for itself", () =>
    Effect.gen(function*() {
      expect(yield* refusal(as(documenter, open, { name: "late", item: "WEB-001", kind: "fix" }))).toBe("only-documents")
      const fields = { goal: "docs/use.md says how it is now", left_out: "The rest", proof: "Following it works" }
      expect(yield* as(documenter, open, { name: "pages", kind: "document", ...fields })).toMatchObject({ writer: "documenter" })
      expect((yield* (yield* Records).get("change", "pages")).value.header).toMatchObject({ item: null, writer: "documenter", kind: "document" })
    }).pipe(Effect.provide(team())))
})

describe("open --replaces", () => {
  it.effect("abandons the other one and opens the new one, as many times as its CTO wants", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* write("late", good)
      yield* news("late")
      yield* openChange("late-2", { replaces: "late" })
      expect(yield* stageOf("late")).toBe("abandoned")
      expect(yield* stageOf("late-2")).toBe("writing")
      expect(yield* news("late")).toMatchObject([{ kind: "change.abandoned", to: "writer/late", wakes: "stops" }])
      const records = yield* Records
      expect((yield* records.get("change", "late")).value.header).toMatchObject({ outcome: "abandoned", abandoned: { by: "general-cto" } })
      expect((yield* records.get("change", "late-2")).value.header.replaces).toBe("late")
      const { git } = yield* Computer
      expect(yield* git("show", "refs/mstack/abandoned/late:src/dates.txt")).toBe("one")
      yield* openChange("late-3", { replaces: "late-2" })
      expect(yield* (yield* Store).rows("flag")).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("is refused for another item, for one that ended, and while a batch checks it", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      expect(yield* refusal(openChange("other", { item: "WEB-002", replaces: "late" }))).toMatchObject({ _tag: "Misused" })
      expect(yield* refusal(openChange("other", { replaces: "nobody" }))).toBe("no-such-change")
      yield* write("late", good)
      yield* submitted("late")
      yield* passes("late")
      yield* runChecks(named("late"), "full")
      yield* approves("late")
      yield* batchEnds("late", "waiting", "checking")
      expect(yield* refusal(openChange("other", { replaces: "late" }))).toBe("in-a-batch")
      expect(yield* stageOf("late")).toBe("queued")
    }).pipe(Effect.provide(team())))
})

describe("open --self --replaces", () => {
  it.effect("starts from new code: nothing of the first approach is in the folder, and it is saved", () =>
    Effect.gen(function*() {
      const { workspace: folder } = yield* openChange("one", { self: true, touches: ["src/"] })
      yield* write("one", good, cto)
      const files = yield* Files
      yield* files.write(`${folder}/junk.txt`, "junk\n")
      yield* files.write(`${folder}/src/dates.txt`, "half\n")
      const { overlaps } = yield* openChange("two", { self: true, replaces: "one", touches: ["src/"] })
      expect(overlaps).toEqual([])
      const { base, git } = yield* Computer
      expect(yield* (yield* Workspaces).look(folder)).toEqual({ folder, head: base, uncommitted: [] })
      expect(yield* git("show", "refs/mstack/abandoned/one:junk.txt")).toBe("junk")
    }).pipe(Effect.provide(team())))

  it.effect("the documenter replaces only what it writes", () =>
    Effect.gen(function*() {
      const fields = { kind: "document", goal: "docs/use.md is right", left_out: "The rest", proof: "Following it works" }
      yield* as(cto, open, { name: "theirs", ...fields })
      expect(yield* refusal(as(documenter, open, { name: "pages", replaces: "theirs", ...fields }))).toBe("only-documents")
      yield* as(documenter, open, { name: "pages", ...fields })
      expect(yield* as(documenter, open, { name: "pages-2", replaces: "pages", ...fields })).toMatchObject({ writer: "documenter" })
    }).pipe(Effect.provide(team())))
})

describe("open --undo", () => {
  it.effect("undoes a merged change on a danger path without an architecture", () =>
    Effect.gen(function*() {
      yield* as(cto, open, { name: "undo-late", undo: "late" })
      const { value: { header } } = yield* (yield* Records).get("change", "undo-late")
      expect(header).toMatchObject({ outcome: "open", touches: ["src/dates.txt"], architecture: null, no_architecture: "It takes out `late` and brings nothing new." })
    }).pipe(Effect.provide(withFiles(changeFile("late", {
      item: "WEB-001", touches: ["src/dates.txt"], no_architecture: "It is one word", outcome: "merged",
      merged: { at: at("10:00"), commit: base, reviewed_commit: base, rounds: 1, batch: null }
    }), { records: { mstackYaml: { danger: ["src/"] } } }))))

  it.effect("is a change of its own, that says what it takes out", () =>
    Effect.gen(function*() {
      const commit = yield* merged()
      const { lines } = yield* as(cto, open, { name: "undo-late", undo: "late" })
      expect(lines[0]).toContain(commit)
      const { value: { header } } = yield* (yield* Records).get("change", "undo-late")
      expect(header).toMatchObject({ item: "WEB-001", kind: "fix", outcome: "open", replaces: null })
      expect(header.goal).toContain(`git revert -m 1 ${commit}`)
      expect(header.merged).toBeUndefined()
      expect(yield* stageOf("undo-late")).toBe("writing")
    }).pipe(Effect.provide(team())))

  it.effect("is refused for one that is not merged or not there", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      expect(yield* refusal(as(cto, open, { name: "undo-late", undo: "late" }))).toBe("not-merged")
      expect(yield* refusal(as(cto, open, { name: "undo-late", undo: "nobody" }))).toBe("no-such-change")
    }).pipe(Effect.provide(team())))
})

describe("open --amend", () => {
  it.effect("corrects the record until it is approved", () =>
    Effect.gen(function*() {
      yield* approving()
      const { lines } = yield* as(cto, open, { name: "late", amend: true, goal: "The date and the hour" })
      expect(lines[0]).toContain("writer/late")
      expect((yield* news("late")).filter(({ kind }) => kind === "change.amended")).toMatchObject([
        { from: "general-cto", to: "writer/late", wakes: "yes", body: { goal: "The date and the hour", left_out: "The date of the receipts", proof: "The case of the 31st, that fails today" } }
      ])
      expect((yield* (yield* Records).get("change", "late")).value.header).toMatchObject({ goal: "The date and the hour", left_out: "The date of the receipts" })
      expect(yield* refusal(as(cto, open, { name: "late", amend: true }))).toBe("empty-field")
      expect(yield* refusal(as(cto, open, { name: "nobody", amend: true, goal: "x" }))).toBe("no-such-change")
      yield* approves("late")
      expect(yield* refusal(as(cto, open, { name: "late", amend: true, goal: "x" }))).toBe("already-approved")
    }).pipe(Effect.provide(team())))
})

describe("open --amend refuses", () => {
  it.effect("the documenter, for a change that it does not write", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      expect(yield* refusal(as(documenter, open, { name: "late", amend: true, goal: "Something else" }))).toBe("only-documents")
      expect((yield* (yield* Records).get("change", "late")).value.header.goal).toBe("An invoice keeps its date")
      const fields = { goal: "docs/use.md is right", left_out: "The rest", proof: "Following it works" }
      yield* as(documenter, open, { name: "pages", kind: "document", ...fields })
      expect(yield* as(documenter, open, { name: "pages", amend: true, goal: "docs/ is right" })).toMatchObject({ change: "pages", lines: [] })
      // Who amends it is who writes it
      expect(yield* news("pages")).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("what `open` would not take, and a key", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      expect(yield* refusal(as(cto, open, { name: "late", amend: true, goal: "x".repeat(20_000) }))).toBe("message-too-long")
      expect(yield* refusal(as(cto, open, { name: "late", amend: true, goal: `ghp_${"a1B2".repeat(9)}` }))).toBe("no-key")
      expect((yield* (yield* Records).get("change", "late")).value.header.goal).toBe("An invoice keeps its date")
    }).pipe(Effect.provide(team())))
})

describe("an `open` that was cut", () => {
  /** As it is when the process ends right after the transaction of the intent. */
  const cut = Effect.fnUntraced(function*(after: "intent" | "record") {
    yield* openChange("late")
    const store = yield* Store
    const { value } = yield* (yield* Records).get("change", "late")
    const header = { ...value.header, name: named("cut"), item: ItemId.make("WEB-002") }
    const row = (yield* store.row("change", { name: named("late") }))!
    yield* store.transaction((tx) =>
      Effect.gen(function*() {
        yield* tx.insert("change", { ...row, name: named("cut"), item: ItemId.make("WEB-002"), writer: writerOf("cut"), state: "opening" })
        yield* tx.intend({ kind: "open", subject: "cut", data: { header, gives_up: null, flag: null } as never })
      }))
    if (after === "record") {
      yield* (yield* Records).write({ message: "Open cut", by: "general-cto", records: [{ kind: "change", id: "cut", rev: 0, value: { ...value, header } }] })
    }
  })
  const isWhole = Effect.gen(function*() {
    expect(yield* stageOf("cut")).toBe("writing")
    expect(kindsOf(yield* news("cut"))).toEqual(["change.assigned to writer/cut"])
    expect(yield* (yield* Store).rows("intent", { done_at: null })).toEqual([])
    expect(yield* (yield* Files).info((yield* Workspaces).folderOf(writerOf("cut")))).toBeDefined()
    expect((yield* (yield* Records).get("change", "cut")).value.header.item).toBe("WEB-002")
  })

  it.effect("is ended at the next start, once", () =>
    Effect.gen(function*() {
      yield* cut("intent")
      expect(yield* finishCut).toEqual([])
      yield* isWhole
      expect(yield* finishCut).toEqual([])
      expect(yield* news("cut")).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("goes on from the record, when whoever asked for it asks again", () =>
    Effect.gen(function*() {
      yield* cut("record")
      expect(yield* refusal(as(web, open, { name: "cut", item: "WEB-002", kind: "fix" }))).toBe("name-used")
      expect(yield* openChange("cut", { item: "WEB-002" })).toMatchObject({ change: "cut", writer: "writer/cut" })
      yield* isWhole
    }).pipe(Effect.provide(team())))
})
