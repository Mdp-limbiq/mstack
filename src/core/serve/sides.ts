import { Effect } from "effect"
import { join } from "node:path"
import { printAddress } from "../schema/address.ts"
import { sha256 } from "../schema/hash.ts"
import type { ChangeName } from "../schema/ids.ts"
import { endedStages } from "../schema/stages.ts"
import type { ChangeRow, ServeRow } from "../schema/tables/index.ts"
import type { ServeSide, ServeState } from "../schema/tables/serve.ts"
import { Store } from "../services/store.ts"
import { Workspaces } from "../services/workspaces.ts"
import { workspacesIn } from "../workspaces/names.ts"

/** It runs, or it is going to, or it is ending. */
export const liveStates = ["wanted", "starting", "ready", "stopping"] as const satisfies ReadonlyArray<ServeState>
export const isLive = ({ state }: Pick<ServeRow, "state">) => (liveStates as ReadonlyArray<ServeState>).includes(state)

export const hasEnded = ({ state }: Pick<ChangeRow, "state">) => (endedStages as ReadonlyArray<string>).includes(state)

export const reviewerOf = (change: ChangeName) => printAddress({ role: "reviewer", change })

/** Where it runs: the clone of who writes the change, or one of the two of its reviewer. */
export const cloneOf = Effect.fnUntraced(function*({ name, writer }: Pick<ChangeRow, "name" | "writer">, side: ServeSide) {
  const { folderOf } = yield* Workspaces
  return side === "change" ? folderOf(writer) : join(folderOf(reviewerOf(name)), side)
})

/**
 * The home, the temporary folder and the log of one, beside its clone and never in it: a role could put a link in the place
 * of the log, and mstack would write where it leads. The name is short because a socket in its temporary folder has to fit
 * in 104 letters, and has a point because no change has one.
 */
export const ownFolder = (project: string, { change, side }: Pick<ServeRow, "change" | "side">) => {
  const root = join(workspacesIn(project), `serve.${sha256(`${change} ${side}`).slice(0, 8)}`)
  return { root, home: join(root, "home"), temporary: join(root, "tmp"), log: join(root, "log") }
}

/** The two folders of a reviewer, that go with its review. */
export const reviewSides = ["base", "branch"] as const satisfies ReadonlyArray<ServeSide>

/**
 * Before the folders of a change are taken away: waits until nothing of it runs in them. The supervisor ends it by itself
 * when the change ends or its reviewer does, so this only gives it the time. `sides`: only those folders go, and what the
 * writer has running goes on.
 */
export const untilStopped = Effect.fnUntraced(function*(change: ChangeName, sides: ReadonlyArray<ServeSide> = ["change", ...reviewSides]) {
  const store = yield* Store
  const live = store.row("serve", { change, side: { in: sides }, state: { in: liveStates } })
  yield* store.waitFor(Effect.map(live, (row) => row === undefined ? true : undefined)).pipe(
    // With no supervisor nobody ends it, and at its next start it finds what is left
    Effect.timeoutOption("20 seconds")
  )
})
