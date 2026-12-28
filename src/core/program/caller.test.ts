import { describe, expect, it } from "vitest"
import { teamRoles } from "../schema/ids.ts"
import type { TeamRole } from "../schema/ids.ts"
import { findCaller, isTheOwner, nameOf, readSessionMark, who, writeCaller, writeSessionMark } from "./caller.ts"
import type { Caller, Surroundings, Who } from "./caller.ts"

const isRole = (name: Who): name is TeamRole => (teamRoles as ReadonlyArray<string>).includes(name)

const from = (one: Partial<Surroundings>) =>
  findCaller({ env: {}, inputIsTerminal: false, anyTerminal: false, registered: undefined, ...one })

describe("who calls", () => {
  it("is the owner at a terminal, also with something on standard input", () => {
    expect(from({ anyTerminal: true, inputIsTerminal: true })).toEqual({ _tag: "Owner", inputIsTerminal: true })
    expect(from({ anyTerminal: true })).toEqual({ _tag: "Owner", inputIsTerminal: false })
  })

  it("is the registered chat, whichever the terminal", () => {
    const registered = { tool: "claude", id: "a" } as const
    expect(from({ env: { CLAUDE_CODE_SESSION_ID: "a" }, anyTerminal: true, registered })).toEqual({ _tag: "Controller", tool: "claude", chat: "a" })
    expect(from({ env: { CLAUDE_CODE_SESSION_ID: "b" }, anyTerminal: true, registered })._tag).toBe("Chat")
    // The same id in the other tool is another chat
    expect(from({ env: { CODEX_THREAD_ID: "a" }, registered })._tag).toBe("Chat")
  })

  it("is the session before anything else, and nothing that a role sets takes that away", () => {
    const env = { MSTACK_SESSION: "7:reviewer/fechas:/p", MSTACK_CALLER: "owner:terminal", CLAUDE_CODE_SESSION_ID: "a" }
    expect(from({ env, anyTerminal: true, inputIsTerminal: true })).toEqual({
      _tag: "InsideSession",
      mark: { session: "7", address: "reviewer/fechas", project: "/p" }
    })
    expect(from({ env: { MSTACK_SESSION: "broken" }, anyTerminal: true })).toEqual({ _tag: "InsideSession", mark: undefined })
  })
})

it("writes and reads the marks, with any folder", () => {
  const mark = { session: "7", address: "line-cto/pagos", project: "/a b/c:d\ne" }
  expect(readSessionMark(writeSessionMark(mark))).toEqual(mark)
  const callers: ReadonlyArray<Caller> = [
    { _tag: "Owner", inputIsTerminal: true },
    { _tag: "Owner", inputIsTerminal: false },
    { _tag: "Controller", tool: "codex", chat: "a:b" },
    { _tag: "Supervisor" }
  ]
  for (const caller of callers) expect(from({ env: { MSTACK_CALLER: writeCaller(caller)! } })).toEqual(caller)
})

describe("the caller that travels to a server", () => {
  const callers: Readonly<Record<Exclude<Who, TeamRole>, Caller>> = {
    owner: { _tag: "Owner", inputIsTerminal: true },
    controller: { _tag: "Controller", tool: "codex", chat: "a:b" },
    chat: { _tag: "Chat", chats: [{ tool: "claude", id: "a:b,c=d" }, { tool: "codex", id: "e" }] },
    supervisor: { _tag: "Supervisor" },
    service: { _tag: "Service" }
  }

  it.each(who)("%s", (name) => {
    if (isRole(name)) {
      // It is known by its session, on the computer where dsh runs, and never by what a variable says
      expect(writeCaller({ _tag: "Role", role: name, address: `${name}/x`, session: "7" })).toBeUndefined()
      return
    }
    const found = from({ env: { MSTACK_CALLER: writeCaller(callers[name])! }, anyTerminal: true })
    expect(found).toEqual(callers[name])
    expect(nameOf(found as Caller)).toBe(name)
  })

  it("is a chat also when nobody knows which", () =>
    expect(from({ env: { MSTACK_CALLER: writeCaller({ _tag: "Chat", chats: [] })! } })).toEqual({ _tag: "Chat", chats: [] }))
})

it("takes as the owner a person at the keyboard, or their words from the registered chat", () => {
  const chat: Caller = { _tag: "Controller", tool: "claude", chat: "a" }
  expect(isTheOwner({ _tag: "Owner", inputIsTerminal: true }, undefined)).toBe(true)
  expect(isTheOwner({ _tag: "Owner", inputIsTerminal: false }, undefined)).toBe(false)
  expect(isTheOwner({ _tag: "Owner", inputIsTerminal: false }, "sí")).toBe(false)
  expect(isTheOwner(chat, "sí")).toBe(true)
  expect(isTheOwner(chat, " \n")).toBe(false)
  expect(isTheOwner({ _tag: "Supervisor" }, "sí")).toBe(false)
})
