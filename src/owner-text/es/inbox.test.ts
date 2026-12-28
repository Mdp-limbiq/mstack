import { describe, expect, it } from "vitest"
import { everyProgram } from "../../core/program/contract.ts"
import type { AnyProgram } from "../../core/program/contract.ts"
import { answer } from "../../core/program/contracts/answer.ts"
import { inbox } from "../../core/program/contracts/inbox.ts"
import { pending } from "../../core/program/contracts/pending.ts"
import { request } from "../../core/program/contracts/request.ts"
import { send } from "../../core/program/contracts/send.ts"
import texts from "./inbox.ts"

/** What the owner's chat may write with. `send` says these only to a role: the owner's side is over all of them, and does not direct a change. */
const contracts: ReadonlyArray<AnyProgram["contract"]> = [answer, inbox, pending, request, send]
const never = ["stop-not-yours", "direct-it"]

describe("what a server refused", () => {
  it("has its reason in Spanish, for each rule of the commands that the owner's chat writes with", () => {
    const rules = contracts.flatMap(({ forms }) =>
      Object.values(forms).filter(({ who, writes }) => who.includes("controller") && writes !== false).flatMap(({ refusals }) => refusals))
    // The last one is of the records, when somebody else writes the same one all the time
    const all = [...new Set([...rules, everyProgram.notYours, everyProgram.sameId, "other-rev"])].filter((rule) => !never.includes(rule))
    expect(all.length).toBeGreaterThan(20)
    const without = all.filter((rule) =>
      texts.refused({ host: "casa", program: "send", about: undefined, option: undefined, rule, said: "in English", words: undefined }).includes("in English"))
    expect(without).toEqual([])
  })
})
