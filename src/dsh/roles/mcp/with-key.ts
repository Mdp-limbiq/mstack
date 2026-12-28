import { readFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { url } from "node:inspector"
import { keyVariable, readKeyLines } from "../../../core/capabilities/key-lines.ts"

// Node loads it before a server of others that signs in with something: src/core/capabilities/room.ts. The variables of its
// key are in `process.env` for who asks for them by their name, and are not in the environment of the process nor of the ones
// that it starts, where any program of the computer could read them. Another Node that it starts loads this too.

// With this signal Node opens a debugger to any program of the computer. Somebody who listens to it takes its place
process.on("SIGUSR1", () => {})

const refuse = () => {
  if (url() === undefined) return
  console.error("somebody opened a debugger in this server, and it could read its key")
  process.exit(1)
}
refuse()
const keys = new Map<PropertyKey, string>(readKeyLines(readFileSync(process.env[keyVariable]!, "utf8")))
// One that was asked before the signal had who listens to it
setImmediate(refuse).unref()

process.env = new Proxy(process.env, {
  get: (its, name) => keys.get(name) ?? Reflect.get(its, name),
  has: (its, name) => keys.has(name) || Reflect.has(its, name),
  // Who copies all of them, as it is done to start another program, does not take it
  getOwnPropertyDescriptor: (its, name) =>
    keys.has(name)
      ? { value: keys.get(name), configurable: true, enumerable: false, writable: true }
      : Reflect.getOwnPropertyDescriptor(its, name),
  set: (its, name, value) => {
    keys.delete(name)
    return Reflect.set(its, name, value)
  },
  deleteProperty: (its, name) => {
    keys.delete(name)
    return Reflect.deleteProperty(its, name)
  }
})
syncBuiltinESMExports()
