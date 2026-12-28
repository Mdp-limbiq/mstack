import { Effect, Layer, Stream } from "effect"
import { figuresByDay, since } from "../core/figures/index.ts"
import { program } from "../core/program/contract.ts"
import { events } from "../core/program/contracts/events.ts"
import { layerRecords } from "../core/records/index.ts"
import { settings } from "../core/settings.ts"
import { Store } from "../core/services/store.ts"
import { layerStore } from "../core/state/index.ts"
import { layerSystem } from "../platform/layer.ts"

/** A project has hundreds of thousands, and they are not all in memory at once. */
const page = (after: number, limit: number) =>
  Effect.flatMap(Store, (store) => store.rows("event", since(after), { order: ["seq"], limit }))
const nextPage = (after: number, limit: number) =>
  Effect.flatMap(Store, (store) => store.waitFor(Effect.map(page(after, limit), (rows) => (rows.length === 0 ? undefined : rows))))

const eventsAfter = (first: number, follow: boolean, limit: number) =>
  Stream.unfold(first, (after) =>
    Effect.map(follow ? nextPage(after, limit) : page(after, limit), (rows) => (rows.length === 0 ? undefined : [rows, rows.at(-1)!.seq] as const))).pipe(
    Stream.flattenIterable
  )

/** It has no text of its own: one JSON for each line, so that a copy is a redirection and `jq` reads it. */
export default program(events, {
  only: {
    run: ({ follow, since: after = 0, stats }) =>
      stats === true
        ? Stream.fromIterableEffect(Effect.map(figuresByDay(after), (days) => days.map(({ day, figures }) => ({ day, figures: { ...figures } }))))
        : Stream.unwrap(Effect.map(settings, ({ kept }) => eventsAfter(after, follow === true, kept.event_page)))
  }
}, Layer.provideMerge(Layer.merge(layerStore, layerRecords), layerSystem))
