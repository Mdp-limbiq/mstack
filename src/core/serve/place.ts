import { Effect } from "effect"
import { priorities } from "../schema/duties.ts"
import { Unavailable } from "../schema/errors.ts"
import type { ServeRow } from "../schema/tables/index.ts"
import { Admission } from "../services/admission.ts"
import { Store } from "../services/store.ts"
import { Ports } from "./ports.ts"

/** The ports of the other folder of the same reviewer, that compares the two. It has them from when it got its place. */
const portsBeside = Effect.fnUntraced(function*({ change, side }: Pick<ServeRow, "change" | "side">) {
  if (side === "change") return undefined
  const other = side === "base" ? "branch" : "base"
  return (yield* (yield* Store).row("serve", { change, side: other, state: { in: ["starting", "ready"] } }))?.port_base ?? undefined
})

/**
 * Waits for the place of a product, that is free when the scope closes. It gets the ports that it had if they are free, for a
 * page that somebody has open.
 */
export const waitForPlace = Effect.fnUntraced(function*(row: Pick<ServeRow, "change" | "side" | "port_base">) {
  const { areFree } = yield* Ports
  const beside = Effect.provideService(portsBeside(row), Store, yield* Store)
  const { give, port_base } = yield* (yield* Admission).wait({ purpose: "serve", class: priorities.review, before: row.port_base, beside, areFree })
  return port_base === null ? yield* new Unavailable({ needs: "ten free ports", says: "its place has none" }) : { give, port_base }
})
