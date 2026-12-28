import { describe, expect, it } from "vitest"
import { existsSync } from "node:fs"
import { openTo } from "./room.ts"
import { serversOf } from "./servers.ts"

const service = (name: string, writes = true) => ({ name, command: ["npx", "-y", "its-package"] as const, roles: ["writer"] as const, writes })

describe("the key of a service, in the command of the sandbox", () => {
  const key = "/a \"home\"/keys/its"

  it("is open to that server after what closes the folder of the keys", () => {
    expect(openTo(["sandbox-exec", "-p", "(version 1) (deny file-read* (subpath \"/a\"))", "--", "npx", "--", "x"], { key })).toEqual(
      ["sandbox-exec", "-p", "(version 1) (deny file-read* (subpath \"/a\")) (allow file-read* (literal \"/a \\\"home\\\"/keys/its\"))", "--", "npx", "--", "x"]
    )
    expect(openTo(["/usr/bin/bwrap", "--tmpfs", "/a/keys", "--", "npx", "--", "x"], { key })).toEqual(
      ["/usr/bin/bwrap", "--tmpfs", "/a/keys", "--ro-bind", key, key, "--", "npx", "--", "x"]
    )
  })

  it("changes nothing for one that has none, or in a sandbox that is not known", () => {
    expect(openTo(["bwrap", "--", "x"], { key: undefined })).toEqual(["bwrap", "--", "x"])
    expect(openTo(["another", "--", "x"], { key })).toEqual(["another", "--", "x"])
  })
})

describe("the servers of a project", () => {
  it("has none when the project names none", () => {
    expect(serversOf(undefined)).toEqual([])
  })

  it("starts the ones of mstack with the Node of mstack, from their files", () => {
    const [browser, simulator] = serversOf({
      browser: { command: ["mstack-browser", "/a/browser"], roles: ["reviewer"] },
      "ios-simulator": { command: ["mstack-simulator"], roles: ["writer"] }
    })
    expect(browser).toMatchObject({ name: "browser", need: "browser", written: "mstack-browser /a/browser", slots: undefined, roles: ["reviewer"] })
    expect(browser!.command).toEqual([process.execPath, expect.stringMatching(/browser\.(ts|mjs)$/), "/a/browser"])
    expect(existsSync(browser!.command[1]!)).toBe(true)
    // The computer has one for all when the project does not say how many
    expect(simulator).toMatchObject({ need: "ios-simulator", slots: 1 })
  })

  it("puts what only reads in front of a service that may not write", () => {
    const [reads, writes] = serversOf({ mcp: [service("a", false), service("b")] })
    expect(reads!.command).toEqual([process.execPath, expect.stringMatching(/only-reads\.(ts|mjs)$/), "npx", "-y", "its-package"])
    expect(writes!.command).toEqual(["npx", "-y", "its-package"])
  })

  for (const [name, says] of [["a b", /letters, digits/], ["a__b", /no two _ together/], ["browser", /a tool of mstack/], ["x".repeat(33), /32 at most/]] as const) {
    it(`leaves out a service named ${name}, and says why`, () => {
      expect(serversOf({ mcp: [service(name)] })[0]!.wrong).toMatch(says)
    })
  }

  it("leaves out the second of two with one name", () => {
    expect(serversOf({ mcp: [service("a"), service("a")] }).map(({ wrong }) => wrong)).toEqual([undefined, "another one has its name"])
  })
})
