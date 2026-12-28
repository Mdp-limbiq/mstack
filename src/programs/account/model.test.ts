import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { layerRecords } from "../../../test/support/records.ts"
import { defaultProject } from "../../../test/support/world.ts"
import { layerTeam } from "../../core/accounts/fixtures/team.ts"
import { address, facturas } from "../../core/guidance/fixtures/facturas.ts"
import { accounts, providers } from "../../core/records/fixtures/machine.ts"
import { readOpened } from "../../core/records/machine-files.ts"
import { tableFaults } from "../../core/records/roles-table.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { Refused } from "../../core/schema/errors.ts"
import { AccountId, ChangeName } from "../../core/schema/ids.ts"
import { RoleKey } from "../../core/schema/records/project.ts"
import { Guidance } from "../../core/services/guidance.ts"
import { Records } from "../../core/services/records.ts"
import { Stages } from "../../core/services/stages.ts"
import { MachineStore } from "../../core/services/store.ts"
import { modelOf } from "../../dsh/supervisor/model-of.ts"
import { actOnce, chat, controller, generalCto, read, refusal } from "../owner-side/fixtures/desk.ts"
import record from "../record.ts"
import model from "./model.ts"

const owner = { _tag: "Owner", inputIsTerminal: true } as const
const row = { pool: "main", model: "gpt-4.1", effort: "high" }
const choose = { role: "writer", ...row }
const words = "La B para la línea web"
const served = providers.providers.map((one) => one.id === "plan" ? { ...one, reached_by: { adapter: "pi-ai" as const, provider: "openai" } } : one)
const withRoles = (roles: typeof defaultProject.roles, change: Partial<typeof accounts> = {}) =>
  layerTeam({ "project.yaml": printYaml({ ...defaultProject, roles }) }, { providers: served, accounts: change })
const onKey = { ...defaultProject.roles, writer: { ...defaultProject.roles["writer"]!, pool: "spare" } }
const project = withRoles(defaultProject.roles)

/** A refused choice must leave both project.yaml and the decision log untouched. */
const denied = Effect.fnUntraced(function*(given: object, rule: string) {
  const records = yield* Records
  const commit = yield* records.commit
  const error = yield* Effect.flip(actOnce(model, "only", given, { caller: owner }))
  expect(error).toBeInstanceOf(Refused)
  expect(error).toMatchObject({ rule })
  expect(yield* records.commit).toBe(commit)
  expect(yield* records.decisionLog).toEqual([])
  return error
})

describe("account model", () => {
  it.live("the owner at a terminal sets a row and can read the whole table without changing it", () =>
    Effect.gen(function*() {
      expect(yield* actOnce(model, "only", choose, { caller: owner })).toEqual({ ...defaultProject.roles, writer: row })
      expect(yield* read(model, "only", {})).toContain("model: gpt-4.1")
      const records = yield* Records
      expect((yield* records.get("project")).value.header.rev).toBe(2)
      expect(yield* records.decisionLog).toMatchObject([{ actor: "owner", subject: "roles/writer", why: "The owner changed it at their terminal" }])
    }).pipe(Effect.provide(project)))

  it.live("the registered chat sets one line with the owner's words in the decision log", () =>
    Effect.gen(function*() {
      const given = { ...choose, role: "writer/web", words }
      yield* actOnce(model, "only", given, { caller: controller })
      const records = yield* Records
      expect((yield* records.get("project")).value.header.roles).toEqual({ ...defaultProject.roles, "writer/web": row })
      expect(yield* records.decisionLog).toMatchObject([{ actor: "owner", subject: "roles/writer/web", why: words, evidence: "mstack account model" }])
    }).pipe(Effect.provide(project)))

  it.live("the owner sets the model that record put refused to the general CTO", () =>
    Effect.gen(function*() {
      const roles = { ...defaultProject.roles, writer: row }
      const given = { kind: "project", rev: 1, record: printYaml({ ...defaultProject, roles }) }
      expect(yield* refusal(record, "put", given, { caller: generalCto })).toBe("not-your-record")
      const records = yield* Records
      expect((yield* records.get("project")).value.header).toEqual(defaultProject)
      expect(yield* records.decisionLog).toEqual([])
      expect(yield* actOnce(model, "only", choose, { caller: owner })).toEqual(roles)
      expect((yield* records.get("project")).value.header).toEqual({ ...defaultProject, rev: 2, roles })
      expect(yield* records.decisionLog).toMatchObject([{ actor: "owner", subject: "roles/writer", decision: "gpt-4.1 high main" }])
    }).pipe(Effect.provide(project)))

  it.live("a new line keeps the writer's choices by kind and danger", () =>
    Effect.gen(function*() {
      yield* actOnce(model, "only", { ...choose, role: "writer/web" }, { caller: owner })
      const saved = yield* (yield* Records).get("project")
      expect(saved.value.header.roles).toMatchObject({ "writer/web": { ...row, by_kind: { fix: { effort: "medium" } }, by_danger: { model: "gpt-4.1-mini" } } })
      const change = { line: "web", kind: "fix", touches: ["src/money/tax.ts"] }
      const chosen = yield* modelOf(address("writer/tax"), "writer", ChangeName.make("tax")).pipe(Effect.provide(Layer.merge(
        layerRecords({ files: { "project.yaml": saved.text }, mstackYaml: { danger: ["src/money/"] } }),
        Layer.mock(Stages)({ of: () => Effect.succeed({ facts: { change } } as never) })
      )))
      expect(chosen).toEqual({ model: "gpt-4.1-mini", effort: "medium", pool: "main" })
    }).pipe(Effect.provide(withRoles({
      ...defaultProject.roles,
      writer: { ...defaultProject.roles["writer"]!, by_kind: { fix: { effort: "medium" } }, by_danger: { model: "gpt-4.1-mini" } }
    }))))

  it.live.each([
    { pool: "spare", model: "model-a", by_kind: { fix: { model: "model-a" } } },
    { pool: "spare", model: "model-a", by_danger: { model: "model-a" } },
    { ...row, by_danger: { model: "model-a" } }
  ])("refuses a new line whose pool cannot serve an inherited choice from %j", (writer) =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(actOnce(model, "only", { ...choose, role: "writer/web" }, { caller: owner }))
      expect(error).toMatchObject({
        rule: "outside-table", says: "main does not serve model-a", satisfy: expect.stringContaining("mstack account list")
      })
      const records = yield* Records
      expect((yield* records.get("project")).value.header.roles).not.toHaveProperty("writer/web")
      expect(yield* records.decisionLog).toEqual([])
    }).pipe(Effect.provide(withRoles({ ...defaultProject.roles, writer: { ...writer, effort: "high" } }))))

  it.live("no role, unregistered chat or controller without the owner's words can set a model", () =>
    Effect.gen(function*() {
      for (const caller of [chat, generalCto]) {
        expect(yield* refusal(model, "only", { ...choose, words }, { caller })).toBe("not-yours")
        expect(yield* refusal(model, "only", {}, { caller })).toBe("not-yours")
      }
      expect(yield* refusal(model, "only", choose)).toBe("not-the-owner")
      expect(yield* refusal(model, "only", { ...choose, words: "  " })).toBe("not-the-owner")
      expect(yield* refusal(model, "only", { ...choose, words }, { caller: owner })).toBe("not-the-owner")
      expect(yield* (yield* Records).decisionLog).toEqual([])
    }).pipe(Effect.provide(project)))

  it.live("refuses a closed pool, unknown model, missing price, unknown line or the writer's model for review", () =>
    Effect.gen(function*() {
      yield* denied({ ...choose, pool: "theirs" }, "outside-table")
      yield* denied({ ...choose, role: "architect", pool: "ghost" }, "outside-table")
      yield* denied({ ...choose, model: "not-served" }, "outside-table")
      yield* denied({ ...choose, pool: "spare", model: "not-priced" }, "model-without-price")
      yield* denied({ ...choose, role: "writer/other" }, "project-role-line")
      yield* denied({ ...choose, role: "reviewer", model: "model-a" }, "reviewer-other-model")
      expect(yield* actOnce(model, "only", {})).toEqual(defaultProject.roles)
    }).pipe(Effect.provide(project)))

  it.live.each(["writer", "writer/web"])("refuses another account of the same provider for %s", (role) =>
    denied({ role, ...onKey.writer, pool: "other" }, "change-of-account").pipe(Effect.provide(withRoles(onKey))))

  it.live("refuses two accounts with the same identity", () =>
    denied({ ...choose, role: "architect" }, "same-identity").pipe(Effect.provide(withRoles(defaultProject.roles, {
      accounts: accounts.accounts.map((one) => one.id === "plan-2" ? { ...one, identity: "b***@example.com" } : one)
    }))))

  it.live("refuses too many accounts across projects", () =>
    denied({ ...choose, role: "architect" }, "too-many-accounts").pipe(Effect.provide(withRoles(defaultProject.roles, {
      used: { otro: { plan: "plan-2" } }
    }))))

  it.live("refuses a change of effort while the account is spent", () =>
    Effect.gen(function*() {
      yield* (yield* MachineStore).transaction((tx) => tx.put("account_state", {
        account: AccountId.make("key-1"), state: "spent", places: 1, resets_at: null, next_try_at: null, seen_at: null, ask_at: null
      }))
      const given = { role: "writer", ...onKey.writer, effort: "low" }
      expect(yield* denied(given, "quota-is-no-reason")).toMatchObject({ satisfy: "It goes on by itself when the quota is back." })
    }).pipe(Effect.provide(withRoles(onKey))))

  it.live("the table refuses a model without a price in by_danger", () =>
    Effect.gen(function*() {
      const { header } = (yield* (yield* Records).get("project")).value
      const key = RoleKey.make("writer")
      const writer = { ...header.roles[key]!, by_danger: { model: "model-z" } }
      const after = { ...header, roles: { ...header.roles, [key]: writer } }
      const faults = yield* Effect.fromResult(tableFaults(yield* readOpened, "facturas", header, after))
      expect(faults).toMatchObject([{ rule: "model-without-price", says: expect.stringContaining("model-z") }])
    }).pipe(Effect.provide(withRoles(onKey))))

  it.live("accepts another provider for a role", () =>
    Effect.gen(function*() {
      expect(yield* actOnce(model, "only", choose, { caller: owner })).toEqual({ ...onKey, writer: row })
      expect((yield* (yield* Records).get("project")).value.header.roles).toEqual({ ...onKey, writer: row })
    }).pipe(Effect.provide(withRoles(onKey))))

  it.live("accepts one model for all when the pools have only one", () =>
    Effect.gen(function*() {
      yield* actOnce(model, "only", choose, { caller: owner })
      yield* actOnce(model, "only", { ...choose, role: "reviewer" }, { caller: owner })
      expect((yield* (yield* Records).get("project")).value.header.roles).toEqual({ "general-cto": row, writer: row, reviewer: row })
    }).pipe(Effect.provide(layerTeam({
      "project.yaml": printYaml({ ...defaultProject, roles: { "general-cto": row } })
    }, {
      accounts: { pools: { main: accounts.pools["main"]! } },
      providers: served.map((one) => one.id === "plan" ? { ...one, prices: { "gpt-4.1": { input: 1, output: 2 } } } : one)
    }))))

  it.effect("the controller sees missing models in Now and leaves the choices to the owner", () =>
    Effect.gen(function*() {
      const request = (state: string) => {
        const header = { format: "2.0", rev: 1, state, items: [], limit: null, limit_draft: null, evidence: null, tried: null }
        return { "requests/2026-12-20-dates.md": `---\n${printYaml(header)}---\n## Pedido\nCorregir las fechas.\n` }
      }
      const now = (roles: typeof defaultProject.roles, records: Readonly<Record<string, string>> = {}) =>
        Effect.gen(function*() {
          const { turn } = yield* (yield* Guidance).brief(address("controller"), new Set())
          expect((yield* (yield* Records).get("project")).value.header.roles).toEqual(roles)
          return turn.slice(turn.lastIndexOf("**Now**"))
        }).pipe(Effect.provide(facturas({ project: { started_on: "2.0", roles }, records })))
      const chosen = defaultProject.roles["general-cto"]!
      const later = "No model yet for line-cto, writer, reviewer and product: the owner chooses now in a new project, and after the audit's report in one that exists."
      expect(yield* now({})).toBe(`**Now**\n- The owner still needs to choose a model for general-cto, architect and infrastructure-cto. ${later}`)
      expect(yield* now({ "general-cto": chosen, architect: chosen, "infrastructure-cto": chosen })).toBe(`**Now**\n- ${later}`)
      // A draft is not work yet, and one that the owner confirmed is
      expect(yield* now({}, request("draft"))).toBe(`**Now**\n- The owner still needs to choose a model for general-cto, architect and infrastructure-cto. ${later}`)
      expect(yield* now({}, request("confirmed"))).toBe("**Now**\n- The owner still needs to choose a model for general-cto, infrastructure-cto, line-cto, writer, reviewer and product.")
    }))
})
