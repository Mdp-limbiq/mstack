import { Duration, Effect } from "effect"
import { parseArgs } from "node:util"
import { layerSystem } from "../../src/platform/layer.ts"
import { nothingLost } from "../path/nothing-lost.ts"
import { cutTheNetwork } from "../path/two-computers.ts"

// The network between the owner's computer and a server is cut for a real hour while the team works and the owner writes,
// and then what each side has is looked at. It uses no account and no server: the model is scripted, and the server is this
// computer, with its own `sshd` run by this user. Everything is in a folder of the repository that is removed at the end.
//   node test/live/two-computers.ts [--minutes 60]

const { values } = parseArgs({ options: { minutes: { type: "string", default: "60" } } })
const minutes = Number(values.minutes)
if (!(minutes > 0)) {
  console.error("Usage: node test/live/two-computers.ts [--minutes <how long the network is cut>]")
  process.exit(2)
}
const stopped = new AbortController()
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => stopped.abort())

const print = (text: string) => console.log(`${new Date().toISOString()} ${text}`)
Effect.runPromise(cutTheNetwork({ lasts: Duration.minutes(minutes), print }).pipe(Effect.provide(layerSystem)), { signal: stopped.signal }).then((result) => {
  const all = nothingLost(result)
  console.log([
    "",
    `The network was cut for ${Math.round(result.cut / 60)} minutes`,
    ...all.map(([what, holds, saw]) => holds ? `yes  ${what}` : `NO   ${what}\n${JSON.stringify(saw, null, 2)}`),
    all.every(([, holds]) => holds) ? "GOOD" : "NOT GOOD"
  ].join("\n"))
  process.exit(all.every(([, holds]) => holds) ? 0 : 1)
}, (error: unknown) => {
  console.error(error)
  process.exit(3)
})
