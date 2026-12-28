import { Effect } from "effect"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { refuseIfNotYours } from "../../core/owner/index.ts"
import { Place } from "../../core/program/place.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { makeOwner } from "../../notifier/fixtures/folder.ts"
import type { Owner } from "../../notifier/fixtures/folder.ts"

// Which projects a chat writes in, with the files of a real folder and what `--project` can say.

let owner: Owner
beforeEach(() => void (owner = makeOwner()))
afterEach(() => owner.remove())

const chat = { tool: "claude", id: "chat-1" } as const
/** The rule that says no to the chat of that folder, or undefined. */
const refusedIn = (folder: string, project?: string) =>
  Effect.runPromise(refuseIfNotYours({ _tag: "Controller", tool: chat.tool, chat: chat.id }).pipe(
    Effect.provideService(Place, owner.place(folder, project)),
    Effect.as(undefined),
    Effect.catchTag("Refused", ({ rule }) => Effect.succeed(rule))
  ))

describe("the project of a chat", () => {
  it("is the same one by its name and by its path, also with a slash at the end", async () => {
    const folder = owner.project("facturas", chat)
    owner.project("agenda", { tool: "claude", id: "chat-2" })
    const path = join(owner.root, "facturas")
    for (const its of [undefined, "facturas", path, `${path}/`, `${path}//`]) expect({ its, rule: await refusedIn(folder, its) }).toEqual({ its, rule: undefined })
    const other = join(owner.root, "agenda")
    for (const its of ["agenda", other, `${other}/`]) expect({ its, rule: await refusedIn(folder, its) }).toEqual({ its, rule: "not-yours" })
  })

  it("is the same one when its `controller.yaml` has the slash", async () => {
    const folder = owner.project("facturas", chat)
    owner.write(join(folder, "controller.yaml"), printYaml({ format: "2.0", project: `${join(owner.root, "facturas")}/`, host: null, chat }))
    expect(await refusedIn(folder)).toBeUndefined()
    expect(await refusedIn(folder, "facturas")).toBeUndefined()
  })

  it("not-yours: one of a portfolio that has a controller of its own, however its path is written", async () => {
    const folder = owner.portfolio(["facturas", "agenda"], chat)
    const [facturas, agenda] = [join(owner.root, "facturas"), join(owner.root, "agenda")]
    for (const path of [facturas, agenda]) owner.write(join(path, "mstack.yaml"), "")
    expect(await refusedIn(folder, `${agenda}/`)).toBeUndefined()
    owner.giveTo("agenda", join(owner.root, "another chat"))
    for (const its of ["agenda", agenda, `${agenda}/`]) expect({ its, rule: await refusedIn(folder, its) }).toEqual({ its, rule: "not-yours" })
    expect(await refusedIn(folder, `${facturas}/`)).toBeUndefined()
  })
})
