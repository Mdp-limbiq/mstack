import { Effect } from "effect"
import { Unavailable } from "../../core/schema/errors.ts"
import { Processes } from "../../core/services/platform.ts"
import { deviceOf, readDevices, sessionOf } from "./mcp/device.ts"

// The simulator of each session. mstack makes it, starts it and takes it away outside of the sandbox, because it is a
// program of the system that does it. The server that the role uses only drives it: mcp/simulator.ts.

/** The first time, a device takes more than a minute to start. */
const longest = "5 minutes"

const simctl = Effect.fnUntraced(function*(...args: ReadonlyArray<string>) {
  const { exitCode, stderr, stdout } = yield* (yield* Processes).run("xcrun", ["simctl", ...args], { timeout: longest })
  if (exitCode === 0) return stdout
  return yield* new Unavailable({ needs: `simctl ${args[0]}`, says: stderr.trim().slice(-600) || `it ended with ${exitCode}` })
})

const devices = Effect.flatMap(simctl("list", "devices", "--json"), (text) =>
  Effect.try({ try: () => readDevices(text), catch: () => new Unavailable({ needs: "simctl list", says: "it did not answer with a list of devices" }) }))
const find = Effect.fnUntraced(function*(session: string) {
  return (yield* devices).find(({ name }) => name === deviceOf(session))
})

interface Kinds {
  readonly devicetypes?: ReadonlyArray<{ readonly identifier: string; readonly name: string }>
}
/** `simctl` has them from the oldest to the newest, and without a runtime it takes the newest one that goes with it. */
const newestPhone = Effect.fnUntraced(function*() {
  const { devicetypes = [] } = JSON.parse(yield* simctl("list", "devicetypes", "--json")) as Kinds
  const its = devicetypes.findLast(({ name }) => /^iPhone \d+( Pro)?$/.test(name)) ?? devicetypes.findLast(({ name }) => name.startsWith("iPhone"))
  return its === undefined ? yield* new Unavailable({ needs: "a kind of iPhone", says: "Xcode has none" }) : its.identifier
})

/** Makes it if the session has none, and waits until it is on. */
export const startDevice = Effect.fnUntraced(function*(session: string) {
  const its = yield* find(session)
  const udid = its?.udid ?? (yield* simctl("create", deviceOf(session), yield* newestPhone())).trim()
  yield* simctl("bootstatus", udid, "-b")
})

/** Off, with what it has: the session goes on with it in its next turn. */
export const stopDevice = Effect.fnUntraced(function*(session: string) {
  const its = yield* find(session)
  if (its !== undefined && its.state !== "Shutdown") yield* simctl("shutdown", its.udid)
})

export const removeDevice = Effect.fnUntraced(function*(session: string) {
  yield* stopDevice(session)
  const its = yield* find(session)
  if (its !== undefined) yield* simctl("delete", its.udid)
})

/** The ones of sessions of this project that nobody took away, because the computer was turned off or dsh was killed. */
export const removeDevicesOf = Effect.fnUntraced(function*(isOurs: (session: string) => boolean) {
  for (const { name } of yield* devices) {
    const session = sessionOf(name)
    if (session !== undefined && isOurs(session)) yield* removeDevice(session)
  }
})
