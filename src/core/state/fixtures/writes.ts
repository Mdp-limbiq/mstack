// Opens the store of a project at the same time as others, and writes in it.
//   node writes.ts count <root> <who> <how many>    adds to one number that all share, with an event for each time
//   node writes.ts send <root> <who> <how many>     the same, with a message in place of the event
//   node writes.ts keep <root> <request id> <who>   does something once for that id, and says whether it was the first
import { Effect } from "effect"
import { Address } from "../../schema/address.ts"
import type { Refused } from "../../schema/errors.ts"
import { Unavailable } from "../../schema/errors.ts"
import { sha256 } from "../../schema/hash.ts"
import { Uuid } from "../../schema/ids.ts"
import { Version } from "../../schema/telemetry.ts"
import { Store } from "../../services/store.ts"
import type { ProjectWrites } from "../../services/store.ts"
import { storeIn } from "./project.ts"

const [what, root = "", ...rest] = process.argv.slice(2)

type Write = (tx: ProjectWrites, who: string, index: number) => Effect.Effect<unknown, Refused | Unavailable>

const event: Write = (tx, who, index) => tx.event({ actor: who, kind: "service.started", subject: who, data: { name: String(index) } })
const message: Write = (tx, who, index) =>
  tx.send({ kind: "question", from: Address.make(`writer/${who}`), to: Address.make("line-cto/web"), subject: who, body: { text: `${who} ${index}` } })

const count = (write: Write, who: string, times: number) =>
  Effect.gen(function*() {
    const store = yield* Store
    for (let index = 0; index < times; index++) {
      yield* store.transaction((tx) =>
        Effect.gen(function*() {
          // An update is lost if another one writes between the two
          const position = (yield* tx.row("bus_cursor", {}))?.position ?? 0
          yield* write(tx, who, index)
          yield* tx.put("bus_cursor", { generation: "shared", position: position + 1 })
        })
      )
      process.stdout.write(".")
    }
  })

const keep = (id: string, who: string) =>
  Effect.gen(function*() {
    const store = yield* Store
    const call = { request_id: Uuid.make(id), program: "open", version: Version.make("2.0.0"), input_hash: sha256("x") }
    const did = yield* store.transaction((tx) =>
      Effect.andThen(
        tx.event({ actor: who, kind: "service.started", subject: who, data: { name: who } }),
        tx.keepCall({ ...call, exit_code: 0, seconds: 1, failure: null, output: JSON.stringify([who]) })
      )
    ).pipe(Effect.as("first"), Effect.catchTag("AlreadyKept", (error) => Effect.succeed(error._tag)))
    process.stdout.write(did)
  })

const work = what === "count" || what === "send"
  ? count(what === "count" ? event : message, rest[0]!, Number(rest[1]))
  : what === "keep"
  ? keep(rest[0]!, rest[1]!)
  : Effect.fail(new Unavailable({ needs: "a word", says: `${what} is not one` }))

await Effect.runPromise(work.pipe(Effect.provide(storeIn(root))))
