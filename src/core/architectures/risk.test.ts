import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { desk } from "../../programs/owner-side/fixtures/desk.ts"
import { itemFile, requestFile } from "../guidance/fixtures/facturas.ts"
import { ItemId } from "../schema/ids.ts"
import { assignedRisk, riskOf } from "./risk.ts"

const first = "2026-12-20-dates"
const second = "2026-12-21-taxes"
const third = "2026-12-22-payments"
const dates = ItemId.make("WEB-014")
const taxes = ItemId.make("WEB-015")
const payments = ItemId.make("WEB-016")

describe("the risk assigned to an architecture", () => {
  it.effect("prefers each request's own risk, then takes the strongest including older requests", () =>
    Effect.gen(function*() {
      const risk = (...items: Array<ItemId>) => Effect.map(assignedRisk(items, []), (must_hold) => riskOf({ must_hold }))
      expect(yield* risk(dates)).toBe("Low")
      expect(yield* risk(taxes)).toBe("Medium")
      expect(yield* risk(payments)).toBe("High")
      expect(yield* risk(dates, taxes)).toBe("Medium")
      expect(yield* risk(payments, dates, taxes)).toBe("High")
    }).pipe(Effect.provide(desk({
      ...requestFile(first, "Dates", { risk: "Low" }),
      ...requestFile(second, "Taxes", { items: [taxes] }),
      ...requestFile(third, "Payments", { items: [payments] }),
      ...itemFile(dates, "Dates", { request: first }),
      ...itemFile(taxes, "Taxes", { request: second }),
      ...itemFile(payments, "Payments", { request: third }),
      "decision-log.tsv": [
        "at\tactor\tsubject\tdecision\twhy\tevidence",
        `2026-12-21T10:00:00Z\tgeneral-cto\t${first}\tDates\t\trisk=High`,
        `2026-12-21T11:00:00Z\tgeneral-cto\t${second}\tRisk: High\t\tTaxes`,
        `2026-12-21T12:00:00Z\tgeneral-cto\t${second}\tTaxes\t\trisk=Medium tax rate`,
        `2026-12-22T12:00:00Z\tgeneral-cto\t${third}\tTamaño: 1 | Riesgo: alto (dinero) | Incertidumbre: resuelta\t\tPayments`,
        ""
      ].join("\n")
    }))))

  it.effect("needs no log when the request gives the risk", () =>
    Effect.gen(function*() {
      const must_hold = yield* assignedRisk([dates], [`Request risk: Low (decision-log.tsv: ${first})`, "Keep the dates"])
      expect(must_hold).toEqual([`Request risk: High (request: ${first})`, "Keep the dates"])
      expect(riskOf({ must_hold })).toBe("High")
    }).pipe(Effect.provide(desk({
      ...requestFile(first, "Dates", { risk: "High" }),
      ...itemFile(dates, "Dates", { request: first }),
      "decision-log.tsv": "broken\n"
    }))))
})
