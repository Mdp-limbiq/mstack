import { describe, expect, it } from "@effect/vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { warningsIn } from "../scripts/texts.ts"

/** These are the entire instructions for a run, independent of what ships. */
const inspect = async (files: Record<string, string>) => {
  const root = mkdtempSync(join(tmpdir(), "texts-"))
  try {
    for (const name of ["roles", "work", "templates"]) mkdirSync(join(root, name))
    for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text)
    return await warningsIn(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe("npm run texts", () => {
  it("reports a command once with just the readers missing it, using session tools and both controller restrictions", async () => {
    const report = await inspect({
      "guides.yaml": "guides: { writer: [fix], reviewer: [fix], operator: [fix] }",
      "roles/architecture-reviewer.md": "Call `review`.",
      "roles/controller.md": "Run `mstack record get`, `mstack record list` and `mstack request take`.",
      "roles/portfolio-controller.md": "Use `mstack account list` or `mstack guide interview`.",
      "roles/writer.md": "Call `submit`, `send --note`, `check` and `serve`.",
      "work/fix.md": "Use `submit`, then `check`, then `submit`."
    })
    expect(report.unreadable).toEqual([])
    expect(report.commands).toEqual([
      "`roles/controller.md` cites `mstack record list`: controller may not run it",
      "`roles/controller.md` cites `mstack request take`: controller may not run it",
      "`work/fix.md` cites `submit`: reviewer, operator may not run it",
      "`work/fix.md` cites `check`: operator may not run it"
    ])
  })

  it("recognizes commands in code and ignores prose, arguments, guide names and fields", async () => {
    const report = await inspect({
      "guides.yaml": "guides: {}",
      "roles/writer.md": [
        "mstack adds a change. The guide `review` calls the field `merge`. See `git status` and `record.md`.",
        "Run `mstack merge one`.",
        "    mstack merge two",
        "```sh",
        "$ mstack foo --help",
        "echo ok | mstack request unknown",
        "```",
        "Try `mstack account unknown`."
      ].join("\n")
    })
    expect(report.commands).toEqual([
      "`roles/writer.md` cites `mstack merge`: writer may not run it",
      "`roles/writer.md` cites `mstack foo`: no such program",
      "`roles/writer.md` cites `mstack request unknown`: no such action",
      "`roles/writer.md` cites `mstack account unknown`: no such action"
    ])
  })

  it("names a missing guide and still checks the ones it could read", async () => {
    const report = await inspect({
      "guides.yaml": "guides: { reviewer: [missing, available] }",
      "work/available.md": "Call `record_log`."
    })
    expect(report.unreadable).toEqual([expect.stringContaining("work/missing.md")])
    expect(report.commands).toEqual(["`work/available.md` cites `record_log`: reviewer may not run it"])
  })

  it("keeps the size and first literal term findings when the guide list is unreadable", async () => {
    const report = await inspect({
      "guides.yaml": "guides: [",
      "roles/writer.md": "word ".repeat(1700),
      "work/fix.md": "word ".repeat(1200) + "pieceXready",
      "templates/note.md": "word ".repeat(1193) + "touch id\nTouch ID Catalogue\ncatalogue {{all}}"
    })
    expect(report.unreadable).toEqual([expect.stringContaining("guides.yaml")])
    expect(report.sizes).toEqual(["`work/fix.md` has 1201 words (limit 1200)"])
    expect(report.terms).toHaveLength(3)
    expect(report.terms).toContainEqual(expect.stringContaining("note.md:2` mentions `Touch ID`"))
    expect(report.terms).toContainEqual(expect.stringContaining("note.md:2` mentions `catalogue`"))
    expect(report.terms).toContainEqual(expect.stringContaining("note.md:3` mentions `{{all}}`"))
  })
})
