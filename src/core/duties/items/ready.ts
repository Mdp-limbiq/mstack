import { Effect } from "effect"
import { Place } from "../../program/place.ts"
import { Unavailable } from "../../schema/errors.ts"
import type { BacklogItem } from "../../schema/records/backlog.ts"
import type { Milestone } from "../../schema/records/milestones.ts"
import { dangerOf } from "../../schema/records/mstack-yaml.ts"
import type { MstackYaml } from "../../schema/records/mstack-yaml.ts"
import type { ChangeRow } from "../../schema/tables/index.ts"
import { Admission } from "../../services/admission.ts"
import { Git } from "../../services/platform.ts"
import { Records } from "../../services/records.ts"
import { Store } from "../../services/store.ts"
import { aroundNow } from "./around.ts"
import { holdOf } from "./hold-of.ts"
import type { Hold } from "./hold-of.ts"
import { pathsThatMeet } from "./paths.ts"

// Which items of the active milestone can start now, and which of those need a CTO first.

export interface ReadyItem {
  readonly item: BacklogItem
  /** Why it is the turn of a CTO. Undefined: it opens by itself. */
  readonly needs: string | undefined
}

export interface ItemsNow {
  readonly active: Milestone | undefined
  readonly items: ReadonlyArray<BacklogItem>
  /** The changes that have not ended. */
  readonly open: ReadonlyArray<ChangeRow>
  /** In the order of the backlog. */
  readonly ready: ReadonlyArray<ReadyItem>
  readonly holdOf: (item: BacklogItem) => Hold | undefined
}

/** Null when all is there. */
const emptyIn = ({ goal, marked_at, opens, touches }: BacklogItem): string | undefined => {
  const empty = goal === undefined || goal.trim() === "" ? ["goal"] : []
  if (touches === undefined || touches === "unknown" || touches.length === 0) empty.push("touches")
  if (empty.length > 0) return `it has no ${empty.join(", ")}`
  return opens !== "itself" || marked_at == null ? "it has no mark to open by itself" : undefined
}

/** The project's folder, for git. */
const projectFolder = Effect.flatMap(Place, ({ project }) => project).pipe(
  Effect.map(({ path }) => path),
  Effect.catchTag("Misused", (error) => Effect.fail(new Unavailable({ needs: "the project's folder", says: error.says })))
)

/** What was merged since the mark, of the files of an item. */
const mergedSince = Effect.fnUntraced(function*(mark: string, touches: ReadonlyArray<string>, base: string) {
  const git = yield* Git
  const folder = yield* projectFolder
  const now = yield* git.resolve(folder, `refs/heads/${base}`)
  const then = yield* git.resolve(folder, `${mark}^{commit}`)
  if (now === undefined || then === undefined) return undefined
  if (now === then) return []
  const changed = (yield* git.changedFiles(folder, then, now)).flatMap(({ from, path }) => from === undefined ? [path] : [path, from])
  return pathsThatMeet(changed, touches)
})

const needsOf = Effect.fnUntraced(function*(item: BacklogItem, open: ReadonlyArray<ChangeRow>, yaml: MstackYaml) {
  const { base } = yaml
  const empty = emptyIn(item)
  if (empty !== undefined) return empty
  const touches = item.touches as ReadonlyArray<string>
  const met = open.flatMap((change) => {
    const files = change.touches === "unknown" ? [] : pathsThatMeet(touches, change.touches)
    return files.length === 0 ? [] : [`${files.join(", ")} with ${change.name}`]
  })
  if (met.length > 0) return `it shares ${met.join("; ")}, and you say which one goes first`
  const dangers = pathsThatMeet(touches, dangerOf(yaml))
  if (dangers.length > 0) {
    const architectures = yield* (yield* Records).list("architecture")
    if (!architectures.some(({ value: { header } }) => header.state === "decided" && header.items.includes(item.id))) {
      return `${dangers.join(", ")} is where an error costs money, access or data, and it has no architecture that is decided`
    }
  }
  const merged = yield* mergedSince(item.marked_at!, touches, base)
  if (merged === undefined) return `the commit of its mark, ${item.marked_at}, is not in the project`
  return merged.length === 0 ? undefined : `${merged.slice(0, 5).join(", ")} changed since it was marked, so what it says may not be true any more`
})

export const itemsNow = Effect.gen(function*() {
  const records = yield* Records
  const store = yield* Store
  const { active, around, items } = yield* aroundNow
  const open = yield* store.rows("change", { state: { in: ["opening", "open"] } }, { order: ["opened_at", "name"] })
  const nothing: ItemsNow = { active, items, open, ready: [], holdOf: (item) => holdOf(item, around) }

  const started = new Set(open.map(({ item }) => item))
  const mayStart = items.filter((item) => nothing.holdOf(item) === undefined && !started.has(item.id))
  if (mayStart.length === 0) return nothing
  const yaml = yield* records.mstackYaml()
  const inOrder = mayStart.sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1))
  const ready = yield* Effect.forEach(inOrder, (item) => Effect.map(needsOf(item, open, yaml), (needs) => ({ item, needs })))
  return { ...nothing, ready } satisfies ItemsNow
})

/** The ones that nobody has to open. */
export const preparedOf = ({ ready }: ItemsNow): ReadonlyArray<BacklogItem> => ready.flatMap(({ item, needs }) => needs === undefined ? [item] : [])

/** Whether another change fits, with its review and its checks. */
export const hasRoom = Effect.flatMap(Admission, ({ roomForChange }) => roomForChange)
