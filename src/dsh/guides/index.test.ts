import { Context } from "@deepseek-ai/cordis"
import SkillRegistry from "@deepseek-ai/dsh-skill"
import { afterEach, assert, describe, it } from "@effect/vitest"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TeamRole } from "../../core/schema/ids.ts"
import { bodyOf, read } from "../../core/guidance/fixtures/texts.ts"
import * as guides from "./index.ts"

// With the real registry of skills of dsh, that is what the tool `skill` asks.

const undo: Array<() => unknown> = []
afterEach(async () => {
  for (const one of undo.splice(0).reverse()) await one()
})

const skillsOf = async (role: TeamRole, place?: guides.Config["place"]) => {
  const ctx = new Context()
  await ctx.plugin(SkillRegistry, {})
  const fiber = await ctx.plugin(guides, place === undefined ? { role } : { role, place })
  undo.push(() => fiber.dispose())
  return ctx.skills
}

describe("the guides as skills of dsh", () => {
  it("lists and opens the guides of the preset's project, wherever the role works", async () => {
    const mstackHome = mkdtempSync(join(tmpdir(), "guides-"))
    undo.push(() => rmSync(mstackHome, { recursive: true, force: true }))
    const root = join(mstackHome, "instructions", "facturas")
    mkdirSync(join(root, "work"), { recursive: true })
    writeFileSync(join(root, "guides.yaml"), read("guides.yaml").replace(/^  reviewer: .*$/m, "  reviewer: [review]"))
    writeFileSync(join(root, "work/review.md"), "---\nsays: Read this first\n---\nCheck the tax.")
    const skills = await skillsOf("reviewer", { project: "facturas", folder: "/a/project", mstackHome })
    const cwd = "/a/workspace"
    assert.deepStrictEqual((await skills.list({ cwd })).map(({ description }) => description), ["Read this first"])
    assert.equal((await skills.get("review", { cwd }))?.content, "Check the tax.")
  })

  it("lists for a role only the ones of its guide list", async () => {
    const reviewer = await skillsOf("reviewer")
    const listed = await reviewer.list({})
    assert.deepStrictEqual(listed.map((one) => one.name), ["engineering", "formal-model", "owner", "product", "product-check", "production-credentials", "review", "typescript"])
    assert.isTrue(listed.every((one) => one.description.length > 0 && one.invocation.modelInvocable && !one.invocation.userInvocable))
  })

  it("shows a writer the ones of all its work", async () => {
    const names = (await (await skillsOf("writer")).list({})).map((one) => one.name)
    assert.deepStrictEqual(names, ["checks", "engineering", "feature", "fix", "module-shape", "owner", "reshape", "speed", "typescript", "understand", "writing"])
  })

  it("gives the product role its guide, that a CTO does not have", async () => {
    const role = await skillsOf("product")
    assert.deepStrictEqual((await role.list({})).map((one) => one.name), ["owner", "product", "prototype"])
    assert.equal((await role.get("product", {}))!.content, bodyOf("product"))
    const cto = await skillsOf("general-cto")
    assert.isUndefined(await cto.get("product", {}))
  })

  it("gives the general CTO, and no other role, the guide of how a project starts", async () => {
    const cto = await skillsOf("general-cto")
    assert.include((await cto.list({})).map((one) => one.name), "start-a-project")
    assert.equal((await cto.get("start-a-project", {}))!.content, bodyOf("start-a-project"))
    for (const role of ["line-cto", "product", "architect"] as const) {
      const other = await skillsOf(role)
      assert.isUndefined(await other.get("start-a-project", {}), role)
    }
  })

  it("gives who reads an architecture its own, with the preset of a reviewer", async () => {
    const reviewer = await skillsOf("reviewer")
    for (const mode of ["", "_card-kept", "_whole"]) {
      const cwd = `/a/project/.mstack/workspaces/_reviewer-architecture-2026-12-23-notices${mode}`
      assert.deepStrictEqual((await reviewer.list({ cwd })).map((one) => one.name), ["architecture", "architecture-inventory", "architecture-target", "owner", "production-credentials", "review"])
      assert.isDefined(await reviewer.get("architecture-inventory", { cwd }))
      assert.isUndefined(await reviewer.get("product-check", { cwd }))
    }
    assert.isUndefined(await reviewer.get("architecture-inventory", { cwd: "/a/project/.mstack/workspaces/notices.review" }))
  })

  it("gives the text only when it is opened, with no header", async () => {
    const reviewer = await skillsOf("reviewer")
    const [listed] = await reviewer.list({})
    assert.notProperty(listed, "content")
    const opened = await reviewer.get("review", {})
    assert.equal(opened!.content, bodyOf("review"))
  })

  it("does not open one of another role", async () => {
    const reviewer = await skillsOf("reviewer")
    assert.isUndefined(await reviewer.get("plan", {}))
  })
})
