import { appendFileSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// In the place of `xcrun simctl`, for a computer with no Xcode: `xcrun.ts <folder> simctl …`. It keeps its devices in that
// folder, with what it was asked. It answers with the forms that `simctl` documents.

interface Device {
  readonly udid: string
  readonly name: string
  readonly state: string
}

const [folder, , command, ...args] = process.argv.slice(2) as [string, string, string, ...Array<string>]
const kept = join(folder, "devices.json")
const read = () => JSON.parse(readFileSync(kept, "utf8")) as ReadonlyArray<Device>
const write = (devices: ReadonlyArray<Device>) => writeFileSync(kept, JSON.stringify(devices))
const say = (its: unknown) => console.log(typeof its === "string" ? its : JSON.stringify(its))
const fail = (says: string): never => {
  console.error(says)
  process.exit(148)
}
/** Only one that is on answers. */
const on = (udid: string | undefined) => read().some((one) => one.udid === udid && one.state === "Booted") || fail(`Unable to lookup in current state: Shutdown (${udid})`)
const put = (udid: string | undefined, state: string) => write(read().map((one) => one.udid === udid ? { ...one, state } : one))

/** Several run at once, and each one changes the whole list. */
const lock = join(folder, "lock")
while (command !== "openurl") {
  try {
    mkdirSync(lock)
    process.on("exit", () => rmdirSync(lock))
    break
  } catch {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
  }
}

appendFileSync(join(folder, "asked.log"), `${[command, ...args].join(" ")}\n`)

if (command === "list" && args[0] === "devices") say({ devices: { "com.apple.CoreSimulator.SimRuntime.iOS-27-0": read() } })
else if (command === "list" && args[0] === "devicetypes") {
  say({ devicetypes: ["iPhone 16", "iPhone 17 Pro", "iPhone 17 Pro Max", "iPad Air"].map((name) => ({ name, identifier: `type.${name.replaceAll(" ", "-")}` })) })
} else if (command === "list" && args[0] === "runtimes") say(JSON.parse(readFileSync(join(folder, "runtimes.json"), "utf8")))
else if (command === "create") {
  const udid = `UDID-${read().length + 1}`
  write([...read(), { udid, name: args[0]!, state: "Shutdown" }])
  say(udid)
} else if (command === "bootstatus") {
  if (read().find(({ udid }) => udid === args[0])?.state !== "Shutdown") fail("Invalid device")
  put(args[0], "Booted")
} else if (command === "shutdown") put(args[0], "Shutdown")
else if (command === "delete") write(read().filter(({ udid }) => udid !== args[0]))
else if (command === "io") {
  on(args[0])
  writeFileSync(args.at(-1)!, "a picture")
} else if (command === "launch") {
  on(args[1])
  say(`${args[2]}: 4242`)
} else if (command === "openurl" && args[1] === "hangs://") setInterval(() => {}, 60_000)
else if (command === "install" || command === "openurl" || command === "ui") on(args[0])
else if (command === "spawn") {
  on(args[0])
  say("the app said something")
} else fail(`no such command: ${command}`)
