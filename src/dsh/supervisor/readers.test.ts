import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { architectureFile } from "../../core/guidance/fixtures/facturas.ts"
import { assignment, finish } from "../../core/architectures/messages.ts"
import { Records } from "../../core/services/records.ts"
import { pointText } from "../../core/architectures/fixtures/method.ts"
import { Address } from "../../core/schema/address.ts"
import { dutyId, dutyMessageId, dutyRevision } from "../../core/schema/duties.ts"
import { DatedId } from "../../core/schema/ids.ts"
import { Store } from "../../core/services/store.ts"
import { arrives, duty, turnEnds, world } from "./fixtures/world.ts"
import { giveAll } from "./give.ts"
import { recover } from "./recover.ts"

const id = DatedId.make("2026-12-23-notices")
const base = `reviewer/architecture/${id}`
const fresh = Address.make(`${base}/fresh/2026-12-23-one`)
const onPoint = Address.make(`${base}/point-notice-twice/2026-12-23-two`)
const whole = Address.make(`${base}/whole/2026-12-23-three`)
const files = {
  ...architectureFile(id, { state: "proposed", level: 2, points: ["notice-twice"] }),
  "architecture/points/notice-twice.md": pointText([{ at: "today", state: "closed" }], { rev: 1, irreversible: true, from: id, decided: null })
}

it.effect("the readers of an architecture have a session and a pending each, and the one that is lost starts again alone", () => {
  const all = [fresh, onPoint, whole]
  const name = (address: Address) => DatedId.make(address.split("/").at(-1)!)
  const owed = all.map((address) => {
    const subject = `pending/${name(address)}`
    return { ...duty, address, subject, kind: "pending" as const, id: dutyId({ kind: "pending", address, subject }), revision: dutyRevision("pending", { rev: 1 }) }
  })
  const { asked, folders, layer, open } = world({ opens: true, records: { files }, owed })
  return Effect.gen(function*() {
    yield* setClock()
    const store = yield* Store
    const records = yield* Records
    const jobs = yield* Effect.forEach(all, (address) => assignment(id, name(address), address, "Read it."))
    yield* records.write({ by: "supervisor", message: "Read it", records: jobs })
    for (const { address, id: duty, revision } of owed) {
      const message = dutyMessageId({ duty, revision, given: 0, attempt: 0 })
      yield* arrives(`Read it, ${address}.`, "yes", { address, message, kind: "pending", subject: id })
    }
    // Nobody is there, so what is said to it starts no session
    yield* arrives("Judge it", "yes", { address: Address.make(`${base}/judge`), kind: "question", subject: id })
    yield* giveAll
    expect(asked.filter((what) => what === "open")).toHaveLength(3)
    expect(folders.toSorted()).toEqual(all.map((address) => `bring ${address}`))
    expect((yield* store.rows("session", { state: "busy" })).map(({ address }) => address).toSorted()).toEqual(all)
    const first = yield* store.rows("session", { role: "reviewer" })
    expect(new Set(first.map(({ id }) => id)).size).toBe(3)
    expect(yield* store.rows("inbox", { state: "dropped" })).toMatchObject([{ address: `${base}/judge` }])

    // Two of them end with their report, and the third one is lost with its dsh
    for (const address of [fresh, onPoint]) {
      yield* records.write({ by: address, message: "Reported", records: [yield* finish(yield* records.get("pending", name(address)), "Reported")] })
      yield* turnEnds(address, { _tag: "Ended" })
    }
    owed.splice(0, 2)
    open.clear()
    yield* recover
    yield* pass("1 minute")
    asked.length = 0
    yield* giveAll
    expect(asked.filter((what) => what === "open")).toHaveLength(1)
    expect(asked.at(-1)).toContain(`Read it, ${whole}.`)
    expect((yield* store.rows("session", { role: "reviewer" }))).toHaveLength(4)
    expect((yield* store.rows("session", { state: "busy" })).map(({ address }) => address)).toEqual([whole])
  }).pipe(Effect.provide(layer))
})
