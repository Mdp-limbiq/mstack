import { Effect } from "effect"
import type { DatedId } from "../schema/ids.ts"
import { hasEnded } from "../schema/records/release.ts"
import type { ReleaseState } from "../schema/records/release.ts"
import { Records } from "../services/records.ts"
import { isByPage } from "./by-page.ts"

const day = 24 * 60 * 60 * 1000

const open: ReadonlyArray<ReleaseState> = ["pending", "running"]

/** What is under way, and the last one of each environment when it failed. `isByPage`: the owner approves it at the provider. */
export const releasesNow = Effect.gen(function*() {
  const records = yield* Records
  const all = (yield* records.list("release")).map(({ id, value: { header } }) => ({ id: id as DatedId, ...header }))
  if (all.length === 0) return []
  const ended = all.filter(({ state }) => hasEnded({ state })).toSorted((a, b) => ((a.approved_at ?? "") < (b.approved_at ?? "") ? -1 : 1))
  const last = new Map(ended.map((one) => [one.environment, one.id]))
  const shown = all.filter(({ environment, id, state }) => open.includes(state) || (state === "failed" && last.get(environment) === id))
  const decisions = shown.length === 0 ? [] : yield* records.list("decision")
  return shown.map((one) => {
    const decision = decisions.find(({ value }) => value.header.release === one.id)
    return { ...one, decision: decision?.id as DatedId | undefined, isByPage: isByPage(decision?.value) }
  })
})

/** Only running releases stay on the progress line beyond the day of approval. */
export const releasesOfToday = Effect.fnUntraced(function*(now: number) {
  const all = (yield* (yield* Records).list("release")).map(({ value: { header } }) => header)
  return all.flatMap(({ approved_at, environment, state }) =>
    state === "running" || ((state === "approved" || hasEnded({ state })) && approved_at !== null && Date.parse(approved_at) > now - day)
      ? [{ environment, approved_at, state: state as "approved" | "running" | "finished" | "failed" }]
      : [])
})
