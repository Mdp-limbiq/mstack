import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { startingRecords } from "../../../test/support/world.ts"
import architecture from "../../programs/architecture.ts"
import flag from "../../programs/flag.ts"
import research from "../../programs/research.ts"
import { one, owedOf, run } from "../../core/architectures/fixtures/programs.ts"
import { raiseFlag } from "../../core/duties/state/raise-flag.ts"
import { Address } from "../../core/schema/address.ts"
import { Store } from "../../core/services/store.ts"
import { itemFile, layerTeam, openChange } from "../../core/stages/fixtures/team.ts"
import { ctoAbove } from "./task.ts"

const web = Address.make("line-cto/web")
const question = { question: "Where is the zone?", known: "nothing" }

it.effect("a flag about an address is owed by the one that is told, and that one settles it", () =>
  (Effect.gen(function*() {
    const store = yield* Store
    yield* openChange("late")
    const [asked] = yield* run(web, research, "ask", { questions: [question] })
    const { id } = yield* one(web, architecture, "ask", { slug: "dates", items: [], problem: "The date", must_hold: [], left_out: "The rest" })
    const [ofArchitect] = yield* run(Address.make(`architect/${id}`), research, "ask", { questions: [question] })
    const about = [
      [`researcher/${asked.id}`, web],
      [`architect/${id}`, web],
      [`reviewer/architecture/${id}`, web],
      ["writer/late", web],
      ["reviewer/late", web],
      [`researcher/${ofArchitect.id}`, "general-cto"],
      [web, "general-cto"],
      ["documenter", "general-cto"]
    ] as const
    for (const [address, whose] of about) {
      const subject = Address.make(address)
      // As `stuck.ts` raises it
      const to = (yield* ctoAbove(subject))!
      yield* raiseFlag(store, { facts: ["stuck", subject], subject, text: `${subject} does nothing`, to })
      const [told] = yield* store.rows("outbox", { kind: "flag", subject })
      const duty = (yield* owedOf("flag")).find((one) => one.subject === subject)
      expect([address, told!.address, duty?.address]).toEqual([address, whose, whose])
      const row = yield* store.row("flag", { subject })
      expect(yield* one(to, flag, "settle", { id: row!.id, found: "It had a wrong path" })).toMatchObject({ state: "settled" })
    }
  }) as Effect.Effect<unknown>).pipe(
    Effect.provide(layerTeam({ records: { files: { ...startingRecords({ lines: ["web", "api"] }), ...itemFile() } } }) as any)
  ) as Effect.Effect<unknown>, 30_000)
