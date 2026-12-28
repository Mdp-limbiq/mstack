import { Effect, Schedule } from "effect"
import { join } from "node:path"
import { Processes } from "../../core/services/platform.ts"
import type { Reads } from "./reads.ts"

const supplies = "/sys/class/power_supply"

const supplyOf = Effect.fnUntraced(function*({ text }: Reads, name: string) {
  const [type, scope, online, status] = yield* Effect.all(
    ["type", "scope", "online", "status"].map((one) => Effect.map(text(join(supplies, name, one)), (said) => said?.trim()))
  )
  return { type, scope, online, status }
})
const suppliesOf = Effect.fnUntraced(function*(reads: Reads) {
  const all = yield* Effect.forEach(yield* reads.names(supplies), (name) => supplyOf(reads, name))
  // The battery of a mouse is here too
  return all.filter(({ scope, type }) => type !== undefined && scope !== "Device")
})
const holds = ({ type }: { readonly type: string | undefined }) => type === "Battery" || type === "UPS"

/** A computer with no battery is plugged in. One with a battery is while something feeds it, or while the battery does not feed it. */
export const pluggedIn = Effect.fnUntraced(function*(reads: Reads) {
  const all = yield* suppliesOf(reads)
  const batteries = all.filter(holds)
  if (batteries.length === 0) return true
  const chargers = all.filter((one) => !holds(one) && one.online !== undefined)
  // A battery of emergency says that it is being used while its cable goes on being there
  if (batteries.some(({ status, type }) => type === "UPS" && status === "Discharging")) return false
  return chargers.length > 0 ? chargers.some(({ online }) => online !== "0") : !batteries.some(({ status }) => status === "Discharging")
})

/** What the maker says that it is: desktops, laptops and tablets. `systemd` has the same list for `hostnamectl chassis`. */
const personal = new Set([3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 30, 31, 32, 35, 36])

/** Whether it may go to sleep when nobody touches it. A server and a virtual machine do not. */
export const maySleep = Effect.fnUntraced(function*(reads: Reads) {
  if (personal.has(Number(yield* reads.text("/sys/class/dmi/id/chassis_type")))) return true
  return (yield* suppliesOf(reads)).some(({ type }) => type === "Battery")
})

/**
 * As on a Mac: not for being idle, and a closed lid or a person who asks for it still puts it to sleep. `tail` ends with this
 * process, also when nobody could tell it to, and the hold with it.
 */
export const keepAwake = Effect.fnUntraced(function*(reads: Reads, why: string) {
  if (!(yield* maySleep(reads))) return
  const processes = yield* Processes
  const args = ["--what=idle", "--mode=block", "--who=mstack", `--why=${why}`, "tail", `--pid=${process.pid}`, "-f", "/dev/null"]
  const start = processes.start("systemd-inhibit", args, { env: { LC_ALL: "C" }, endAfter: "1 second" })
  const { exitCode } = yield* start
  const warn = (says: string) => Effect.logWarning(`the computer may go to sleep: ${says}`)
  const another = Effect.scoped(Effect.flatMap(start, (one) => one.exitCode)).pipe(
    Effect.andThen((code) => warn(`systemd-inhibit ended with ${code}`)),
    Effect.catch((error) => warn(error.message))
  )
  // Slower than on a Mac: it is the system that may refuse it, and it would go on refusing
  yield* Effect.ignore(exitCode).pipe(
    Effect.andThen(Effect.sleep("1 second")),
    Effect.andThen(Effect.repeat(another, Schedule.spaced("1 minute"))),
    Effect.forkScoped
  )
})
