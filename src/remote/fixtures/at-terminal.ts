import { Effect, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { findPlace } from "../../core/program/find-place.ts"
import { Place } from "../../core/program/place.ts"
import { Remote } from "../../core/services/remote.ts"
import layer from "../index.ts"

// `mstack account add` of a project of a server, in the terminal that this process has.

const project = { name: "facturas", path: "/srv/facturas", host: "casa", controller: undefined }
const code = await Effect.runPromise(
  Effect.flatMap(Remote, (remote) =>
    Stream.runCollect(remote.run({
      project,
      program: "account",
      args: ["add", "plan"],
      input: undefined,
      caller: { _tag: "Owner", inputIsTerminal: process.stdin.isTTY === true },
      requestId: randomUUID(),
      writes: true
    }))).pipe(
      Effect.map((all) => all.map((one) => one._tag === "End" ? one.code : one._tag)),
      Effect.catch((error) => Effect.succeed(error.message)),
      Effect.provide(layer),
      Effect.provideServiceEffect(Place, findPlace({ folder: process.cwd(), project: undefined, env: process.env }))
    )
)
console.log(`ended with ${JSON.stringify(code)}`)
