import { describe, expect, it } from "vitest"
import { hasOurs, whyNotHooks, withOurs, withoutOurs } from "./codex-hooks.ts"
import { add, takeOut } from "./json-text.ts"

const own = (command: string) => ({ hooks: [{ type: "command", command }] })
const every = {
  "with nothing": "{}",
  "with other keys": "{\n\t\"about\": \"mine\",\n\t\"list\": [1, 2 , {\"a\": \"}]\\\"\"}]\n}\n",
  "with hooks of the owner, as they like them": `{ "hooks": {
    "Stop": [ ${JSON.stringify(own("say done"))} ],
      "PreToolUse": [
        ${JSON.stringify(own("mstackish hook"))},
        ${JSON.stringify(own("echo mstack"))}
      ] }, "z": null }`,
  "with empty lists": "{\"hooks\": {\"Stop\": [], \"SessionStart\": [ ]}}",
  "with an empty object": "{\n  \"hooks\": {}\n}\n",
  "in four spaces": `${JSON.stringify({ hooks: { UserPromptSubmit: [own("a"), own("b")] }, last: [] }, null, 4)}\r\n`
}

describe("the hooks.json of an owner", () => {
  it.each(Object.entries(every))("%s: the three go in after theirs, once, and out with every byte as it was", (_, text) => {
    const before = JSON.parse(text) as { readonly hooks?: Record<string, ReadonlyArray<unknown>> }
    expect(hasOurs(text)).toBe(false)
    const written = withOurs(text)
    expect(hasOurs(written)).toBe(true)
    expect(withOurs(written)).toBe(written)
    const after = JSON.parse(written) as { readonly hooks: Record<string, ReadonlyArray<unknown>> }
    for (const [event, groups] of Object.entries(before.hooks ?? {})) expect(after.hooks[event]!.slice(0, groups.length)).toEqual(groups)
    for (const event of ["SessionStart", "UserPromptSubmit", "Stop"]) expect(after.hooks[event]).toHaveLength((before.hooks?.[event]?.length ?? 0) + 1)
    expect(JSON.parse(withoutOurs(written, text))).toEqual(before)
  })

  it("keeps what the owner did in it after mstack, beside its entries and inside them", () => {
    const written = JSON.parse(withOurs("{}")) as any
    written.hooks.Stop.push(own("say done"))
    written.hooks.SessionStart[0].hooks.push({ type: "command", command: "echo hello" })
    written.more = true
    expect(JSON.parse(withoutOurs(JSON.stringify(written), "{}"))).toEqual({
      hooks: { SessionStart: [own("echo hello")], Stop: [own("say done")] },
      more: true
    })
  })

  it("puts an entry of another version as it is now, and leaves one for each event", () => {
    const old = JSON.stringify({ hooks: { Stop: [own("[ -f controller.yaml ] || exit 0; mstack hook stop --tool codex"), own("mine")] } })
    expect(hasOurs(old)).toBe(false)
    const written = withOurs(old)
    expect(hasOurs(written)).toBe(true)
    expect(withoutOurs(written)).toContain("mine")
    expect(withoutOurs(written)).not.toContain("--tool codex")
  })

  it("is not understood when its form is another one", () => {
    for (const text of ["", "{,}", "[]", "null", "{\"hooks\": []}", "{\"hooks\": {\"Stop\": {}}}", "{\"hooks\": {\"Stop\": [1]}}", "{\"hooks\": {\"Stop\": [{\"hooks\": 1}]}}"]) {
      expect(whyNotHooks(text), text).toBeDefined()
    }
    for (const text of Object.values(every)) expect(whyNotHooks(text)).toBeUndefined()
  })
})

describe("a change in a text of JSON", () => {
  it("touches only what changes", () => {
    expect(add("{ \"a\" : [1,2] }", ["a"], 3)).toBe("{ \"a\" : [1,2, 3] }")
    expect(add("{\n    \"a\": 1\n}", [], [], "b")).toBe("{\n    \"a\": 1,\n    \"b\": []\n}")
    expect(takeOut("{ \"a\": 1, \"b\" : 2 , \"c\": 3 }", ["b"])).toBe("{ \"a\": 1 , \"c\": 3 }")
    expect(takeOut("[ 1, 2 ]", [0])).toBe("[ 2 ]")
    expect(takeOut("{\"a\": {\"x\": \"\\\\\\\"}\"}}", ["a", "x"])).toBe("{\"a\": {}}")
    expect(takeOut("[1]", [4])).toBe("[1]")
    expect(() => add("{}", ["a"], 1)).toThrow("there is no list at a")
  })
})
