import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import record from "../../programs/record.ts"
import { cto, find, inGit, infra, web } from "../architectures/fixtures/method.ts"
import { one } from "../architectures/fixtures/programs.ts"
import { printYaml } from "../schema/codec.ts"
import { Day } from "../schema/ids.ts"
import { Files, Processes } from "../services/platform.ts"
import { Computer, layerTeam } from "../stages/fixtures/team.ts"
import { closeToolsHere, credentialDates, productionNames } from "./credentials.ts"
import { datesOf } from "./dates.ts"

// `record put credentials`, in the real branch of a project, with a home that is made for it.

const row = {
  name: "DATABASE_URL",
  what: "runtime-secret",
  environment: "production",
  created_by: "owner",
  lives_in: "The store of secrets of the provider, database-url",
  used_by: ["api"],
  can: "Read and write every invoice",
  rotation: { due: "2027-03-01", how: "runbooks/rotate-database.md" },
  revoke: { by: "owner", how: "The page of the store, with Disable" },
  logged_in: "The log of access of the store"
}
const tool = (...token_files: ReadonlyArray<string>) => ({ name: "the cloud", token_files, prints: ["cloud auth print"] })
const inventory = (rows: ReadonlyArray<object> = [row], more: object = {}) =>
  printYaml({ format: "2.0", rev: 0, credentials: rows, tools: [], test_keys: null, ...more })
const put = (text: string, rev = 0, by = infra) => one(by, record, "put", { kind: "credentials", rev, record: text })
const refused = (text: string, by = infra) => Effect.map(Effect.flip(put(text, 0, by)), (error) => error as { readonly rule?: string; readonly says?: string })

const test = (name: string, body: Effect.Effect<unknown, unknown, any>) =>
  it.effect(name, () => (body as Effect.Effect<unknown>).pipe(Effect.provide(layerTeam({ realRecords: true }) as any)) as Effect.Effect<unknown>, 60_000)

/** Put together here, so that no scan takes it for one. */
const madeUp = `${"ghp"}_${"Ab1".repeat(12)}`
const closed = Effect.gen(function*() {
  const { mstackHome } = yield* Computer
  return yield* (yield* Files).readIfThere(join(mstackHome, "closed.yaml"))
})

describe("the inventory of credentials", () => {
  test("is written by who answers for infrastructure, and says its dates", Effect.gen(function*() {
    for (const other of [web, cto]) expect((yield* refused(inventory(), other)).rule).toBe("not-your-record")
    expect(yield* put(inventory())).toMatchObject({ kind: "credentials", rev: 1 })
    expect(yield* inGit("credentials")).toContain("name: DATABASE_URL")
    // The same call again wrote it already
    expect(yield* put(inventory())).toMatchObject({ rev: 1 })
    const { header } = (yield* find("credentials"))!.value
    const more = { ...header, credentials: [...header.credentials, { ...header.credentials[0]!, name: "OLD_KEY", rotation: { due: Day.make("2026-12-01"), how: "by hand" } }, { ...header.credentials[0]!, name: "a job", rotation: { expires: "with each job" } }] }
    expect(credentialDates(more, Day.make("2026-12-23"))).toEqual({
      count: 3,
      passed: [{ name: "OLD_KEY", due: "2026-12-01" }],
      coming: [{ name: "DATABASE_URL", due: "2027-03-01" }]
    })
    expect(credentialDates(more, Day.make("2027-03-01")).coming).toHaveLength(1)
    expect(productionNames(more)).toEqual(["DATABASE_URL", "OLD_KEY"])
  }))

  test("writes a credential with no date from the owner and never marks it due", Effect.gen(function*() {
    expect(yield* put(inventory([{ ...row, rotation: { due: null } }]))).toMatchObject({ kind: "credentials", rev: 1 })
    const { header } = (yield* find("credentials"))!.value
    expect(header.credentials[0]!.rotation).toEqual({ due: null })
    expect(credentialDates(header, Day.make("2099-12-31"))).toEqual({ count: 1, passed: [], coming: [] })
    expect(yield* datesOf).toEqual([])
  }))

  test("refuses one with no date, with no log or with a value, each by its name, and writes nothing", Effect.gen(function*() {
    const { rotation: _, ...noDate } = row
    const { logged_in: __, ...noLog } = row
    const cases = [
      ["credential-dates", inventory([noDate])],
      ["credential-log", inventory([noLog])],
      ["secret", inventory([{ ...row, can: `It is ${madeUp}` }])],
      ["secret", inventory([{ ...row, value: "a word" }])],
      ["credential-place", inventory([{ ...row, lives_in: "~/.config/cloud/token" }])],
      ["credential-shared", inventory([{ ...row, environment: ["production", "test"] }])]
    ] as const
    for (const [rule, text] of cases) {
      const refusal = yield* refused(text)
      expect(refusal.rule).toBe(rule)
      expect(JSON.stringify(refusal)).not.toContain(madeUp)
    }
    expect(yield* find("credentials")).toBeUndefined()
  }))

  test("closes the files of tokens that it names, and takes none out", Effect.gen(function*() {
    yield* put(inventory([row], { tools: [tool("~/.config/cloud/token")] }))
    expect(yield* closed).toBe(printYaml({ format: "2.0", files: ["~/.config/cloud/token"] }))
    yield* put(inventory([row], { tools: [tool("~/.other/token")] }), 1)
    yield* put(inventory([row]), 2)
    expect(yield* closed).toBe(printYaml({ format: "2.0", files: ["~/.config/cloud/token", "~/.other/token"] }))
    // A list that was lost is made again from the inventories of now
    const { mstackHome } = yield* Computer
    yield* (yield* Files).remove(join(mstackHome, "closed.yaml"))
    yield* put(inventory([row], { tools: [tool("~/.other/token")] }), 3)
    yield* (yield* Files).remove(join(mstackHome, "closed.yaml"))
    yield* closeToolsHere
    expect(yield* closed).toContain("~/.other/token")
  }))

  test("refuses a path that would close the home, a project, mstack or the programs", Effect.gen(function*() {
    const { home, mstackHome, project } = yield* Computer
    const files = yield* Files
    // As who keeps the projects in the home
    yield* files.makeFolder(join(home, "work"))
    for (const [path, says] of [
      ["~/.mstack", /mstack inside/],
      ["~/.m", /mstack inside/],
      ["~/.mstack/state", /inside mstack/]
    ] as const) {
      const refusal = yield* refused(inventory([row], { tools: [tool(path)] }))
      expect(refusal, path).toMatchObject({ rule: "tool-path", says: expect.stringMatching(says) })
    }
    // A link to the folder above the project has the project inside
    yield* (yield* Processes).run("ln", ["-s", join(project, ".."), join(home, "work", "all")])
    expect(yield* refused(inventory([row], { tools: [tool("~/work/all")] }))).toMatchObject({ rule: "tool-path", says: expect.stringMatching(/the home inside; .*the project facturas inside/) })
    expect(yield* closed).toBeUndefined()
    expect(yield* files.info(join(mstackHome, "closed.yaml"))).toBeUndefined()
  }))
})
