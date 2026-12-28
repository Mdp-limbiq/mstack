import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { layerStore } from "../../../test/support/store.ts"
import { Address } from "../../core/schema/address.ts"
import { Slug, Time, Uuid } from "../../core/schema/ids.ts"
import type { SessionPlan } from "../../core/services/host.ts"
import { Store } from "../../core/services/store.ts"
import { filledFor } from "./filled.ts"

const session = Uuid.make("00000000-0000-4000-8000-000000000001")
const id = "2026-12-23-invoice-dates"
const planOf = (address: string) => ({ session, address: Address.make(address) }) as SessionPlan

it.effect("a researcher, an architect, the product role and who reads an architecture do not say which one is theirs", () =>
  Effect.gen(function*() {
    expect(yield* filledFor("research", planOf(`researcher/${id}`))).toEqual({ id })
    expect(yield* filledFor("architecture", planOf(`architect/${id}`))).toEqual({ slug: id })
    expect(yield* filledFor("product", planOf(`product/${id}`))).toEqual({ id })
    // The architecture of a reader is the one of its address: whether it may report is of its pending
    expect(yield* filledFor("review", planOf(`reviewer/architecture/${id}`))).toEqual({ architecture: id })
    // Who asks for either one has nothing to fill
    expect(yield* filledFor("research", planOf("general-cto"))).toEqual({})
    expect(yield* filledFor("architecture", planOf("general-cto"))).toEqual({})
    expect(yield* filledFor("product", planOf("general-cto"))).toEqual({})
  }).pipe(Effect.provide(layerStore)))
