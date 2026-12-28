import { execFile } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deviceVariable, readDevices } from "./device.ts"
import { serve, tool } from "./stdio.ts"

// `mstack-simulator`: the device of this session, driven with `xcrun simctl`. The plugin of dsh makes it, starts it and
// takes it away: a role only uses it.

/** What is running, to stop it when it does not end. */
let running = new AbortController()

const simctl = (...args: ReadonlyArray<string>): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile("xcrun", ["simctl", ...args], { maxBuffer: 64 * 1024 * 1024, signal: running.signal }, (error, stdout, stderr) =>
      error === null ? resolve(stdout) : reject(new Error(`simctl ${args[0]}: ${stderr.trim() || error.message}`)))
  )

const identifierOf = (path: string): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile("plutil", ["-extract", "CFBundleIdentifier", "raw", join(path, "Info.plist")], (error, stdout) =>
      error === null ? resolve(stdout.trim()) : reject(new Error(`${path} is not an app: it has no identifier`)))
  )

/** By its name, because it is made again when the session comes back. */
const device = async (): Promise<string> => {
  const name = process.env[deviceVariable]
  const its = readDevices(await simctl("list", "devices", "--json")).find((one) => one.name === name)
  if (its === undefined) throw new Error("this session has no device")
  return its.udid
}

const picture = async () => {
  const folder = mkdtempSync(join(tmpdir(), "mstack-simulator-"))
  try {
    const file = join(folder, "screen.png")
    await simctl("io", await device(), "screenshot", "--type=png", file)
    return [{ type: "image" as const, data: readFileSync(file).toString("base64"), mimeType: "image/png" }]
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}
const app = { type: "string", description: "The identifier of the app, such as com.example.app" } as const

serve({
  name: "mstack-simulator",
  probe: async () => {
    const { runtimes } = JSON.parse(await simctl("list", "runtimes", "--json")) as { readonly runtimes: ReadonlyArray<{ readonly name: string; readonly isAvailable: boolean }> }
    const its = runtimes.findLast(({ isAvailable, name }) => isAvailable && name.startsWith("iOS"))
    if (its === undefined) throw new Error("Xcode has no iOS to simulate")
    return { program: "/usr/bin/xcrun", version: its.name }
  },
  end: () => Promise.resolve(),
  stop: () => {
    running.abort()
    running = new AbortController()
    return Promise.resolve("It was stopped. The simulator may be busy: try again, or something else")
  },
  tools: [
    tool({
      name: "install",
      description: "Installs in the simulator of this session an app that was built for it, and says its identifier.",
      fields: { path: { type: "string", description: "The folder that ends in .app, built for the simulator" } },
      reads: false,
      run: async ({ path }) => {
        const identifier = await identifierOf(path)
        await simctl("install", await device(), path)
        return `It is installed: ${identifier}`
      }
    }),
    tool({
      name: "launch",
      description: "Starts an app that is installed, again if it was running.",
      fields: { app },
      reads: false,
      run: async ({ app }) => (await simctl("launch", "--terminate-running-process", await device(), app)).trim()
    }),
    tool({
      name: "open",
      description: "Opens an address in the simulator, also one that takes to a place of the app.",
      fields: { url: { type: "string", description: "The address" } },
      reads: false,
      run: async ({ url }) => {
        await simctl("openurl", await device(), url)
        return "It was opened"
      }
    }),
    tool({ name: "picture", description: "The screen of the simulator as it is now.", fields: {}, reads: true, run: picture }),
    tool({
      name: "appearance",
      description: "Changes how the whole system looks.",
      fields: { mode: { type: "string", description: "light or dark" } },
      reads: false,
      run: async ({ mode }) => {
        await simctl("ui", await device(), "appearance", mode)
        return `It is ${mode} now`
      }
    }),
    tool({
      name: "logs",
      description: "What an app wrote in the log of the system in the last minutes.",
      fields: { process: { type: "string", description: "The name of the program of the app" }, minutes: { type: "number", description: "How many" } },
      reads: true,
      run: async ({ minutes, process }) => {
        const its = `process == ${JSON.stringify(process)}`
        const said = await simctl("spawn", await device(), "log", "show", "--style", "compact", "--last", `${Math.ceil(minutes)}m`, "--predicate", its)
        return said.trim().split("\n").slice(-200).join("\n")
      }
    })
  ]
})
