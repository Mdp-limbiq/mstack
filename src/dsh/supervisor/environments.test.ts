import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Place } from "../../core/program/place.ts"
import { statusLines } from "../../core/owner/index.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { titleOf } from "../../core/schema/body.ts"
import { Files, Platform, Processes } from "../../core/services/platform.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import { Workspaces } from "../../core/services/workspaces.ts"
import { Computer, itemFile, layerTeam, openChange, writerOf } from "../../core/stages/fixtures/team.ts"
import { Dsh } from "../roles/dsh.ts"
import { pass } from "./fibers/environments.ts"

// The pass that looks for credentials from outside of the sandbox, with real processes and real folders. Each secret is made
// up, and put together here.

const token = `${"glpat"}-${"xY7z".repeat(6)}`
const variable = "MADE_UP_DATABASE_URL"
const row = {
  name: variable, what: "runtime-secret", environment: "production", created_by: "owner", lives_in: "The store of the provider", used_by: ["api"],
  can: "Read every invoice", rotation: { due: "2026-12-20", how: "runbooks/rotate-database.md" }, revoke: { by: "owner", how: "The page of the store" }, logged_in: "The log of the store"
}
const inventory = printYaml({ format: "2.0", rev: 1, credentials: [row], tools: [{ name: "the cloud", token_files: ["~/.cloud/token"], prints: [] }], test_keys: "config/test.env" })

const errors: Array<string> = []
const team = (env: Readonly<Record<string, string>> = {}, files: Readonly<Record<string, string>> = {}) => {
  const place = Layer.effect(Place, Effect.map(Place, (its) => ({ ...its, env: { PATH: process.env["PATH"], ...env } })))
  return Layer.mergeAll(place, Layer.mock(Platform)({ system: "macos", home: "", mstackHome: "", timeZone: Effect.succeed("UTC") }), Layer.mock(Dsh)({ logger: { error: (text: string) => void errors.push(text) } } as never)).pipe(
    Layer.provideMerge(layerTeam({ realRecords: true, world: { files, records: { ...itemFile({ id: "WEB-001" }), "infrastructure/credentials.yaml": inventory } } }))
  )
}

const flags = Effect.gen(function*() {
  const store = yield* Store
  return yield* Effect.forEach(yield* store.rows("flag"), (one) =>
    Effect.map(store.readText({ path: one.text_path, sha256: one.text_sha256 }), (text) => ({ subject: one.subject, text })))
})
/** What the leaks that were found say. Each one is an event of the infrastructure CTO. */
const leaks = Effect.flatMap(Store, (store) =>
  Effect.map(store.rows("infra_event", { kind: "leak.detected" }), (all) =>
    all.map(({ facts, subject }) => ({ subject, text: (facts as { readonly where: ReadonlyArray<string> }).where.join("\n") }))))
const notices = Effect.flatMap(Records, (records) => records.list("notice"))

describe("the watch of the environments", () => {
  it.effect("a program that has the name of a credential is a leak and a notice, with the name and not the value", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      // Not one of the system: a Mac hides the environment of its own programs
      const wait = ["-e", "process.stdout.write('here'); setInterval(() => {}, 1000)"]
      const started = yield* processes.start(process.execPath, wait, { env: { [variable]: token } })
      const ofRole = yield* processes.start(process.execPath, wait, { env: { [variable]: token, MSTACK_SESSION: "a-session" } })
      yield* Effect.all([processes.identify(started.pid), processes.identify(ofRole.pid)])
      errors.length = 0
      yield* pass
      expect(errors).toEqual([])
      expect(yield* leaks).toEqual([{ subject: variable, text: expect.stringContaining("The environment of node,") }])
      const [notice, ...others] = yield* notices
      expect(others).toEqual([])
      expect(notice!.value.header).toMatchObject({ kind: "stopped" })
      expect(titleOf(notice!.value)).toContain("node")
      expect(JSON.stringify([yield* flags, yield* leaks, notice!.value])).not.toContain(token)
      expect(JSON.stringify(notice!.value)).toContain(variable)

      // The next hour it is the same one
      const before = yield* flags
      yield* pass
      expect(yield* flags).toEqual(before)
      expect(yield* leaks).toHaveLength(1)
      expect(yield* notices).toHaveLength(1)
    }).pipe(Effect.scoped, Effect.provide(team())) as Effect.Effect<void>, 60_000)

  it.effect("the environment of mstack itself counts", () =>
    Effect.gen(function*() {
      yield* pass
      expect((yield* leaks).map(({ text }) => text)).toContainEqual(expect.stringContaining("The environment of mstack,"))
    }).pipe(Effect.provide(team({ [variable]: token }))) as Effect.Effect<void>, 60_000)
})

describe("the same pass", () => {
  it.effect("finds a key in the folder of a role and in the base, and not in the declared file", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      const folder = (yield* Workspaces).folderOf(writerOf("late"))
      const files = yield* Files
      yield* files.write(join(folder, "config/test.env"), `KEY=${token}\n`)
      yield* pass
      expect((yield* flags).filter(({ subject }) => subject === "late")).toEqual([])
      yield* files.write(join(folder, ".env"), `KEY=${token}\n`)
      yield* pass
      yield* pass
      const [its, ...others] = (yield* flags).filter(({ subject }) => subject === "late")
      expect(others).toEqual([])
      expect(its!.text).toContain("line 1 of .env has what looks like a token of GitLab")
      // The infrastructure CTO revokes it, wherever it is. In the base there is nobody else to take it out
      expect((yield* leaks).map(({ subject, text }) => [subject, text.split(" has what")[0]]).sort()).toEqual([
        ["unknown", "In the base, line 1 of old.ts"],
        ["unknown", "In the folder of the change late, line 1 of .env"]
      ])
      expect((yield* flags).filter(({ text }) => text.includes("old.ts"))).toEqual([])
      expect(JSON.stringify([yield* flags, yield* leaks])).not.toContain(token)
    }).pipe(Effect.provide(team({}, { ".gitignore": ".env\n", "old.ts": `const key = "${token}"\n` }))) as Effect.Effect<void>, 60_000)

  it.effect("tells of another leak for another key in a file of the base that had one", () =>
    Effect.gen(function*() {
      const { git, project } = yield* Computer
      const files = yield* Files
      const inBase = Effect.map(leaks, (all) => all.filter(({ text }) => text.startsWith("In the base")).map(({ text }) => /^In the base, (line \d+ of \S+)/.exec(text)![1]))
      const commit = Effect.fnUntraced(function*(text: string) {
        yield* files.write(join(project, "old.ts"), text)
        yield* git("commit", "--quiet", "--all", "-m", "Change it")
        yield* pass
      })
      yield* pass
      expect(yield* inBase).toEqual(["line 1 of old.ts"])
      yield* commit("const key = theirs()\n")
      // The same line in another place is the same key
      yield* commit(`\n\nconst key = "${token}"\n`)
      expect(yield* inBase).toHaveLength(1)
      yield* commit(`\nconst key = "${token.replace("xY", "yX")}"\n`)
      expect((yield* inBase).sort()).toEqual(["line 1 of old.ts", "line 2 of old.ts"])
    }).pipe(Effect.provide(team({}, { "old.ts": `const key = "${token}"\n` }))) as Effect.Effect<void>, 60_000)

  it.effect("says a date that passed, there and in `status`, and leaves what an older project lacks", () =>
    Effect.gen(function*() {
      const ofDate = Effect.map(flags, (all) => all.filter(({ text }) => text.startsWith(`${variable} had to be changed by 2026-12-20`)))
      yield* pass
      const store = yield* Store
      expect(yield* store.rows("infra_event")).toMatchObject([{ kind: "credential.due", subject: variable, facts: { due: "2026-12-20", by: "owner" } }])
      // It is asked once, and not twice in two wakes. When somebody said that it is done, and the date is the same, it is said again
      expect(yield* ofDate).toEqual([])
      yield* store.transaction((tx) => tx.update("infra_event", { subject: variable }, { answered_at: tx.at, did: "The owner has the step" }))
      yield* pass
      yield* pass
      expect(yield* ofDate).toHaveLength(1)
      const lines = yield* statusLines()
      expect(lines.filter(({ about }) => about === "credential").map(({ text }) => text)).toEqual([`credential ${variable}: had to be changed by 2026-12-20`])
      expect((yield* (yield* Records).find("runbook", "leak"))?.value.header).toMatchObject({ area: "infrastructure", schedule: null })
      expect((yield* (yield* Records).find("runbook", "bootstrap"))?.value.header).toMatchObject({ area: "infrastructure" })
      const { mstackHome } = yield* Computer
      expect(readFileSync(join(mstackHome, "closed.yaml"), "utf8")).toContain("~/.cloud/token")
    }).pipe(Effect.provide(team())) as Effect.Effect<void>, 60_000)
})
