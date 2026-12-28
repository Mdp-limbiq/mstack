import { Effect } from "effect"
import { findings, nothing, patchArguments } from "./release-verify.mjs"
import type { Finding } from "./release-verify.mjs"
import { itemTitle } from "../owner/progress.ts"
import { Place } from "../program/place.ts"
import type { Commit } from "../schema/ids.ts"
import { Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { refuse } from "../stages/work/refuse.ts"

// What goes out in a release: what entered the reviewed base since the last one that ended well in that environment.

export interface Contents {
  /** In the words of the backlog, each once. Undefined: a change that comes from no item. */
  readonly changes: ReadonlyArray<string | undefined>
  /** What it deletes, and who may do what after it. */
  readonly lost: ReadonlyArray<Finding>
  /** Commits that did not enter by the queue, and that the general CTO read. */
  readonly readApart: number
}

/** More than any project has in one patch, and less than what ends the memory of a computer. */
const mostPatch = 512 * 1024 * 1024
const reader = "general-cto"

export const lastReleased = Effect.fnUntraced(function*(environment: string) {
  const all = (yield* (yield* Records).list("release")).flatMap(({ value: { header } }) =>
    header.environment === environment && header.state === "finished" && header.head !== null ? [{ head: header.head, at: header.ended_at ?? header.approved_at ?? "" }] : [])
  return all.sort((a, b) => (a.at < b.at ? -1 : 1)).at(-1)?.head
})

const short = (commit: string) => commit.slice(0, 12)

/** Refuses a head with something that nobody reviewed. */
export const contentsOf = Effect.fnUntraced(function*(head: Commit, last: Commit | undefined) {
  const records = yield* Records
  const git = yield* Git
  const { path } = yield* (yield* Place).project
  const changes = (yield* records.list("change")).map(({ value }) => value.header)
  // What was there before the first change is where the project began
  const since = last ?? changes.toSorted((a, b) => (a.opened.at < b.opened.at ? -1 : 1))[0]?.opened.base
  if (since === undefined) return yield* refuse("not-reviewed", "no change entered the base by the merge queue yet", "Release what the team built and reviewed: the first change that enters makes the first release")

  const byLink = new Map(changes.flatMap((one) => (one.merged == null ? [] : [[one.merged.commit as string, one] as const])))
  const entered = (yield* git.log(path, `${since}..${head}`, { firstParent: true })).toReversed()
  const strange = entered.filter(({ commit }) => !byLink.has(commit))
  const read = new Set(strange.length === 0 ? [] : (yield* records.decisionLog).filter(({ actor }) => actor === reader).map(({ subject }) => subject.trim()))
  const alone = strange.filter(({ commit }) => !read.has(commit))
  if (alone.length > 0) {
    return yield* refuse(
      "not-reviewed",
      `the base has ${alone.length === 1 ? "a commit that" : `${alone.length} commits that`} did not enter by the merge queue: ${alone.slice(0, 5).map(({ commit, subject }) => `${short(commit)} «${subject}»`).join(", ")}`,
      `Tell the general CTO. It reads each one, takes out what is wrong with a change, and writes that it read it: \`record log\` with the whole commit in \`subject\`, such as ${alone[0]!.commit}. The owner is told of it`
    )
  }

  const its = entered.flatMap(({ commit }) => byLink.get(commit) ?? [])

  const titles = yield* Effect.forEach(its, ({ item }) => itemTitle(item))
  const patch = yield* git.run(path, patchArguments(last ?? nothing, head), { maxOutput: mostPatch })
  return { changes: [...new Set(titles)], lost: findings(patch), readApart: strange.length } satisfies Contents
})
