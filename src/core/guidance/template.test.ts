import { assert, describe, it } from "@effect/vitest"
import { render, parseTemplate, slotsRead } from "./template.ts"
import type { Slots } from "./template.ts"
import { bullets, cut, inline, sentence, since } from "./words.ts"

const fact = (text: string) => ({ text, source: "a record" })
const fill = (text: string, slots: Slots) => render({ path: "p.md", text }, slots).lines.map((line) => line.text).join("\n")

describe("a template", () => {
  it("leaves out the line whose slot has no value, and a label with nothing under it", () => {
    assert.strictEqual(fill("**One**\n- a: {{a}}\n\n**Two**\n- b: {{b}}\n", { a: undefined, b: fact("yes") }), "**Two**\n- b: yes")
    assert.strictEqual(fill("**One**\n- a: {{a}}\n- c\n", { a: undefined }), "**One**\n- c")
  })

  it("takes an empty text for no value", () => {
    assert.strictEqual(fill("**One**\n- a: {{a}}\n\n**Two**\n- b: {{b}}\n", { a: fact(" "), b: fact("yes") }), "**Two**\n- b: yes")
  })

  it("leaves out a line that introduces what is not there", () => {
    const text = "**One**\n{{a}}\nWhat was done:\n{{b}}\n{{#if c}}\n**Two**\n{{c}}\n{{/if}}\nend"
    assert.strictEqual(fill(text, { a: fact("1") }), "**One**\n1\n\nend")
    assert.strictEqual(fill(text, { a: fact("1"), c: fact("3") }), "**One**\n1\n\n**Two**\n3\n\nend")
    assert.strictEqual(fill(text, { a: fact("1"), b: fact("2") }), "**One**\n1\nWhat was done:\n2\n\nend")
    assert.strictEqual(fill("What was done:\n{{b}}", {}), "")
    assert.strictEqual(fill("**One**\nWhat was done:\n{{b}}", {}), "")
  })

  it("keeps the lines of a condition and of a list", () => {
    const text = "{{#if failed}}Round {{failed.round}}\n{{/if}}{{#each xs}}- {{name}}\n{{/each}}end"
    assert.strictEqual(fill(text, { xs: [{ name: fact("a") }, { name: fact("b") }] }), "- a\n- b\nend")
    assert.strictEqual(fill(text, { "failed.round": fact("2"), xs: [] }), "Round 2\nend")
  })

  it("does not read a slot inside of a fact", () => {
    assert.strictEqual(fill("- {{a}}", { a: fact("{{b}}"), b: fact("secret") }), "- {{b}}")
  })

  it("keeps the blank lines of a fact", () => {
    assert.strictEqual(fill("x\n\n\n{{a}}", { a: fact("1\n\n\n2") }), "x\n\n1\n\n\n2")
  })

  it("says each source", () => {
    const [line] = render({ path: "p.md", text: "- a: {{a}}" }, { a: fact("1") }).lines
    assert.strictEqual(line!.source, "p.md:1, a record")
  })

  it("counts only printed facts, including each repeated value and excluding whole texts", () => {
    const slots = { a: fact("two words"), runbooks: [{ text: fact("all of it") }], "project.instructions": fact("always whole") }
    const text = "Start {{a}}\n{{a}} {{absent}}\n{{#if absent}}{{a}}{{/if}}{{#each runbooks}}{{text}}{{/each}}\n{{project.instructions}}\n{{a}}"
    assert.equal(render({ path: "p.md", text }, slots).words, 4)
  })

  it("keeps pending work, instructions and role text when even fixed facts overflow", () => {
    const slots = { a: fact("one two three four"), now: fact("do this"), "project.instructions": fact("read it all") }
    const text = "Keep {{a}} and {{a}}.\n{{project.instructions}}\n{{now}}\nFinish."
    const shown = render({ path: "p.md", text }, slots, undefined, 8)
    assert.equal(shown.words, 8)
    assert.deepStrictEqual(shown.lines.map((line) => line.text), ["Keep one two three four and one ….", "read it all", "do this", "Finish."])
  })

  it("names what it reads", () => {
    assert.deepStrictEqual([...slotsRead(parseTemplate("{{a}}{{#if b}}{{b.c}}{{/if}}{{#each d}}{{e}}{{/each}}"))], ["a", "b", "b.c", "d", "d.e"])
  })

  it("checks conditions in their list and accepts a group only as a condition", () => {
    const known = ["failed.round", "overlaps", "overlaps.name"]
    const nodes = parseTemplate("{{#if failed}}{{#each overlaps}}{{#if name}}{{name}}{{/if}}{{/each}}{{/if}}")
    assert.deepStrictEqual([...slotsRead(nodes, known)], ["failed", "overlaps", "overlaps.name"])
    assert.throws(() => slotsRead(parseTemplate("{{failed}}"), known), /unknown slot failed/)
    assert.throws(() => slotsRead(parseTemplate("{{#each overlaps}}{{#if failed}}{{/if}}{{/each}}"), known), /overlaps\.failed/)
  })

  it("is refused when something is not closed", () => {
    assert.throws(() => parseTemplate("{{#if a}}"), /is not closed/)
    assert.throws(() => parseTemplate("a\n{{/if}}"), /closes nothing in line 2/)
    assert.throws(() => parseTemplate("{{#if a}}{{/each}}"), /closes nothing/)
  })
})

describe("how a fact is written", () => {
  it("cuts a long text and says where the rest is", () => {
    assert.strictEqual(cut("one two three", 2, "changes/a.md"), "one two … The rest is in `changes/a.md`.")
    assert.strictEqual(cut("one two three", 2), "one two …")
    assert.strictEqual(cut(" one two ", 2, "x"), "one two")
    const all = Array.from({ length: 121 }, (_, at) => `w${at}`).join(" ")
    assert.include(cut(all), "w119 …")
    assert.notInclude(cut(all), "w120")
  })

  it("shows five of a list and the count of the rest", () => {
    assert.strictEqual(inline(["a", "b"]), "a and b")
    assert.strictEqual(inline(["a", "b", "c", "d", "e", "f", "g"]), "a, b, c, d, e and 2 more")
    assert.strictEqual(bullets(["a", "b", "c", "d", "e", "f"]), "- a\n- b\n- c\n- d\n- e\n- 1 more")
  })

  it("ends a sentence once", () => {
    assert.strictEqual(sentence("a"), "a.")
    assert.strictEqual(sentence("a."), "a.")
    assert.strictEqual(sentence("«¿a?»"), "«¿a?»")
  })

  it("says the day only when it was not today", () => {
    assert.strictEqual(since("2026-12-23T10:42:00Z", "2026-12-23T11:00:00Z"), "10:42")
    assert.strictEqual(since("2026-12-22T10:42:00Z", "2026-12-23T11:00:00Z"), "2026-12-22 10:42")
  })
})
