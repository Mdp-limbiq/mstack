import { Effect } from "effect"
import { Records } from "../../services/records.ts"
import { itemText, valueOf } from "./values.ts"
import { layerSystem, recordsOf } from "./world.ts"

// A process that writes one item in the project of a world: writes-one.ts <project> <item>

const [project = "", id = ""] = process.argv.slice(2)
const world = { project, mstackHome: `${process.env["HOME"]}/.mstack`, env: process.env as Record<string, string> }

await Effect.runPromise(
  Effect.gen(function*() {
    const { commit } = yield* (yield* Records).write({
      records: [{ kind: "backlog", id, rev: 0, value: valueOf("backlog", itemText(id)) }],
      message: id,
      by: "general-cto"
    })
    process.stdout.write(commit)
  }).pipe(Effect.provide(recordsOf(world)), Effect.provide(layerSystem))
)
