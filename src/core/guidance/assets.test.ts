import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { readdirSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { layer as layerFiles } from "../../platform/files.ts"
import { Unavailable } from "../schema/errors.ts"
import { printYaml } from "../schema/codec.ts"
import { Slug } from "../schema/ids.ts"
import { wordsIn } from "../schema/records/record.ts"
import { Guidance } from "../services/guidance.ts"
import { Files } from "../services/platform.ts"
import { promptSlots, readGuides, readGuide, readPrompt, replacements } from "./assets.ts"
import { address, facturas } from "./fixtures/facturas.ts"
import { read } from "./fixtures/texts.ts"

describe("the licences shipped with the guides", () => {
  it("includes the pstack notice", () => {
    const licence = read("LICENSES/pstack-MIT.txt")
    assert.include(licence, "Copyright (c) 2026 Lauren Tan")
    assert.include(licence, "The above copyright notice and this permission notice shall be included in all")
  })

  it("includes the grilling notice", () => {
    const licence = read("LICENSES/grilling-MIT.txt")
    assert.include(licence, "Copyright (c) 2026 Matt Pocock")
    assert.include(licence, "Permission is hereby granted, free of charge, to any person obtaining a copy")
    assert.include(licence, "The above copyright notice and this permission notice shall be included in all")
  })
})

const project = Effect.gen(function*() {
  const files = yield* Files
  const mstackHome = yield* files.temporaryFolder("instructions-")
  const root = join(mstackHome, "instructions", "facturas")
  return { files, root, mstackHome, here: Effect.provide(facturas({ mstackHome })) }
}).pipe(Effect.provide(layerFiles))

describe("the instructions of one project", () => {
  it.effect("every packaged role file reads only slots of its prompt", () =>
    Effect.gen(function*() {
      const files = readdirSync(new URL("../../../guidance/roles/", import.meta.url)).filter((name) => name.endsWith(".md"))
      assert.sameMembers(files, Object.keys(promptSlots).map((name) => `${name}.md`))
      for (const file of files) yield* readPrompt(file.slice(0, -3))
    }).pipe(Effect.provide(layerFiles)))

  it.effect("names an obsolete slot and the replacement that reads it", () =>
    Effect.gen(function*() {
      const { files, root, here } = yield* project
      const file = join(root, "roles/controller.md")
      yield* files.write(file, "{{all}}")
      const error = yield* Effect.flip(readPrompt("controller")).pipe(here)
      assert.instanceOf(error, Unavailable)
      assert.equal(error.needs, file)
      assert.match(error.says, /\ball\b/)
    }))

  it.effect("refuses unknown conditions, list fields and slots of another role in the package", () =>
    Effect.gen(function*() {
      for (const [role, text, name] of [
        ["writer", "{{#if capabilities}}yes{{/if}}", "capabilities"],
        ["writer", "{{#if failed}}{{questions}}{{/if}}", "questions"],
        ["writer", "{{#each items}}{{name}}{{/each}}", "items"],
        ["writer", "{{#each overlaps}}{{other}}{{/each}}", "overlaps.other"],
        ["reviewer", "{{workspace.path}}", "workspace.path"]
      ] as const) {
        const error = yield* Effect.flip(readPrompt(role)).pipe(
          Effect.provideService(Files, { ...yield* Files, readIfThere: () => Effect.succeed(text) })
        )
        assert.instanceOf(error, Unavailable)
        assert.equal(error.needs, `guidance/roles/${role}.md`)
        assert.include(error.says, name)
      }
    }).pipe(Effect.provide(layerFiles)))

  it.effect("drops the line of a known slot with no value", () =>
    Effect.gen(function*() {
      const { files, root, here } = yield* project
      yield* files.write(join(root, "roles/general-cto.md"), "{{project.name}}\nOptional {{project.environments}}")
      const brief = yield* Effect.flatMap(Guidance, (guidance) => guidance.brief(address("general-cto"), new Set())).pipe(here)
      assert.equal(brief.text, "Facturas")
    }))

  it.effect("uses the package until there is a replacement, then reads each file whole", () =>
    Effect.gen(function*() {
      const { files, root, here } = yield* project
      yield* Effect.gen(function*() {
        const guidance = yield* Guidance
        const brief = guidance.brief(address("controller"), new Set())
        assert.equal((yield* readPrompt("writer")).text, read("roles/writer.md"))
        const guides = yield* readGuides()
        assert.notInclude((yield* brief).text, "This project replaces")
        const writer = "Write the test first."
        yield* files.write(join(root, "roles/writer.md"), writer)
        yield* files.write(join(root, "work/plan.md"), "---\nsays: Plan this\n---\nStart here.")
        yield* files.write(join(root, "guides.yaml"), printYaml({ format: "2.0", guides: { ...guides, writer: [] } }))
        yield* files.write(join(root, "catalogue.yaml"), "[")
        assert.equal((yield* readPrompt("writer")).text, writer)
        assert.equal((yield* readPrompt("reviewer")).text, read("roles/reviewer.md"))
        assert.deepStrictEqual(yield* readGuide(Slug.make("plan")), { id: "plan", says: "Plan this", text: "Start here." })
        assert.deepStrictEqual(yield* readGuides(), { ...guides, writer: [] })
        assert.deepStrictEqual(yield* guidance.guides("writer"), [])
        assert.include((yield* brief).turn, "This project replaces guides.yaml, roles/writer.md, work/plan.md.")
        yield* files.write(join(root, "roles/controller.md"), "A different prompt.")
        const { text } = yield* brief
        assert.include(text, "A different prompt.")
        assert.include(text, "roles/controller.md")
        assert.include(text, "catalogue.yaml is no longer read.")
        yield* files.write(join(root, "guides.yaml"), printYaml({ format: "2.0", guides: { ...guides, "portfolio-controller": [] } }))
        assert.deepStrictEqual(yield* guidance.guides("portfolio-controller"), [])
        assert.propertyVal(yield* Effect.flip(guidance.guide(Slug.make("owner"), "portfolio-controller")), "rule", "not-for-controller")
        assert.isNotEmpty(yield* guidance.guide(Slug.make("owner"), "controller"))
        yield* files.remove(join(root, "guides.yaml"))
        assert.isNotEmpty(yield* guidance.guides("writer"))
      }).pipe(here)
    }))

  it.effect("notices a legacy catalogue even when there are no replacements", () =>
    Effect.gen(function*() {
      const { files, root, here } = yield* project
      yield* files.write(join(root, "catalogue.yaml"), "[")
      const { text } = yield* Effect.flatMap(Guidance, (guidance) => guidance.brief(address("controller"), new Set())).pipe(here)
      assert.include(text, "catalogue.yaml is no longer read.")
      assert.notInclude(text, "This project replaces")
    }))

  it.effect("allows 500 words of facts in addition to the entire role file", () =>
    Effect.gen(function*() {
      const { files, root, mstackHome } = yield* project
      const prose = "Keep this. ".repeat(400)
      yield* files.write(join(root, "roles/controller.md"), `${prose}{{project.goal}}\n`.repeat(5))
      const goal = Array.from({ length: 120 }, (_, at) => `word${at}`).join(" ")
      yield* Effect.gen(function*() {
        const { text } = yield* (yield* Guidance).brief(address("controller"), new Set())
        const facts = text.split("\n").slice(0, 5).map((line) => {
          assert.isTrue(line.startsWith(prose))
          return line.slice(prose.length)
        })
        assert.lengthOf(facts, 5)
        assert.equal(wordsIn(facts.join(" ")), 500)
        for (const fact of facts) assert.include(fact, "… The rest is in `mstack record get project`.")
      }).pipe(Effect.provide(facturas({ mstackHome, project: { goal } })))
    }))

  it.effect("names an unbalanced replacement before filling the brief", () =>
    Effect.gen(function*() {
      const { files, root, here } = yield* project
      yield* Effect.gen(function*() {
        const guidance = yield* Guidance
        for (const [role, text, reason] of [
          ["general-cto", "{{#if now}}{{/each}}", "closes nothing"],
          ["controller", "{{#each tasks}}", "not closed"]
        ] as const) {
          const file = join(root, `roles/${role}.md`)
          yield* files.write(file, text)
          const reading = yield* Effect.flip(readPrompt(role))
          const building = yield* Effect.flip(guidance.brief(address(role), new Set()))
          for (const error of [reading, building]) {
            assert.instanceOf(error, Unavailable)
            assert.equal(error.needs, file)
            assert.include(error.says, reason)
          }
        }
      }).pipe(here)
    }))

  it.effect("refuses a malformed packaged template at its source", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(readPrompt("writer")).pipe(
        Effect.provideService(Files, { ...yield* Files, readIfThere: () => Effect.succeed("{{#if now}}") })
      )
      assert.instanceOf(error, Unavailable)
      assert.equal(error.needs, "guidance/roles/writer.md")
      assert.include(error.says, "not closed")
    }).pipe(Effect.provide(layerFiles)))

  it.effect("leaves names that replace nothing out of the controller's notice", () =>
    Effect.gen(function*() {
      const { files, root, here } = yield* project
      yield* files.write(join(root, "roles/generalcto.md"), "hello")
      yield* files.write(join(root, "work/typo.md"), "No such guide.")
      assert.deepStrictEqual(yield* replacements.pipe(here), [])
    }))

  it.effect("refuses paths and ignores links out of the project, including links to another project's folder", () =>
    Effect.gen(function*() {
      const { files, root, here } = yield* project
      const other = root + "-other"
      yield* files.write(join(other, "roles/writer.md"), "Somebody else's prompt.")
      yield* files.write(join(root, "roles/notes.txt"), "Not an instruction.")
      symlinkSync(join(other, "roles/writer.md"), join(root, "roles/writer.md"))
      symlinkSync(join(other, "roles"), join(root, "work"))
      for (const name of ["../writer", join(other, "roles/writer"), "writer.txt", "a/b"]) {
        const error = yield* Effect.flip(readPrompt(name)).pipe(here)
        assert.include(error.message, "invalid instruction name")
      }
      assert.equal((yield* readPrompt("writer").pipe(here)).text, read("roles/writer.md"))
      assert.deepStrictEqual(yield* replacements.pipe(here), [])
      yield* files.remove(root)
      symlinkSync(other, root)
      assert.equal((yield* readPrompt("writer").pipe(here)).text, read("roles/writer.md"))
    }))

  it.effect("names the replacement when it cannot be read or the guide list is invalid", () =>
    Effect.gen(function*() {
      const { files, root, here } = yield* project
      yield* files.makeFolder(join(root, "roles/writer.md"))
      assert.include((yield* Effect.flip(readPrompt("writer")).pipe(here)).message, join(root, "roles/writer.md"))
      const { writer, ...others } = yield* readGuides().pipe(here)
      const list = (guides: object) => printYaml({ format: "2.0", guides })
      for (const text of ["[", "rows: wrong", list(others), list({ ...others, writer, reader: [] }), list({ ...others, writer: ["no-such-guide"] })]) {
        const file = join(root, "guides.yaml")
        yield* files.write(file, text)
        const error = yield* Effect.flip(readGuides()).pipe(here)
        assert.instanceOf(error, Unavailable)
        assert.equal(error.needs, file)
      }
    }))
})
