import { spawn } from "node:child_process"
import type { Readable, Writable } from "node:stream"
import { reasonOf } from "./stdio.ts"

// A browser of the family of Chromium, driven by the pipe that it gives for that. It has no port, so no page and no other
// session can reach it, and it ends by itself when the pipe closes, also when this program is killed.

interface Told {
  readonly id?: number
  readonly method?: string
  readonly sessionId?: string
  readonly params?: any
  readonly result?: any
  readonly error?: { readonly message: string }
}

type Listener = (method: string, params: any, session: string | undefined) => void

export interface Devtools {
  readonly send: (method: string, params?: object, session?: string) => Promise<any>
  readonly listen: (listener: Listener) => void
  readonly end: () => Promise<void>
  /** At once, for one that does not answer. */
  readonly kill: () => Promise<void>
}

const mostKept = 4000
/** In milliseconds. The client of dsh kills a server that did not end four seconds after it was told to, and then what is on the disk stays. */
const longestEnd = 1500
/** What its reporter of crashes says each time that it cannot open the folder of the owner's browser, that is closed to it. */
const isNoise = (line: string) => line.includes("crashpad")

export const startBrowser = (program: string, args: ReadonlyArray<string>, options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv }): Devtools => {
  const child = spawn(program, [...args, "--remote-debugging-pipe"], { ...options, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] })
  const write = child.stdio[3] as Writable
  const read = child.stdio[4] as Readable
  const waiting = new Map<number, { readonly resolve: (value: any) => void; readonly reject: (error: Error) => void; readonly session: string | undefined }>()
  const listeners: Array<Listener> = []
  let printed = ""
  let over: Error | undefined
  let count = 0

  child.stderr!.setEncoding("utf8").on("data", (text: string) => {
    printed = (printed + text).slice(-mostKept)
  })
  const ended = new Promise<void>((resolve) => {
    const stop = (why: string) => {
      over ??= new Error([`the browser ended: ${why}`, ...printed.split("\n").filter((line) => line.trim() !== "" && !isNoise(line)).slice(-4)].join("\n"))
      for (const { reject } of waiting.values()) reject(over)
      waiting.clear()
      resolve()
    }
    child.on("error", (error) => stop(reasonOf(error)))
    child.on("close", (code, signal) => stop(signal ?? `code ${code}`))
  })
  // What was written to one that has just ended. Its end says it
  write.on("error", () => {})

  const take = (text: string) => {
    const { error, id, method, params, result, sessionId } = JSON.parse(text) as Told
    // What was asked to a page that was closed gets no answer
    if (method === "Target.detachedFromTarget") {
      for (const [id, { reject, session }] of waiting) {
        if (session !== params.sessionId) continue
        waiting.delete(id)
        reject(new Error("the page was closed"))
      }
    }
    if (id === undefined) return method === undefined ? undefined : listeners.forEach((listener) => listener(method, params, sessionId))
    const its = waiting.get(id)
    waiting.delete(id)
    return error === undefined ? its?.resolve(result) : its?.reject(new Error(error.message))
  }
  let pieces: Array<Buffer> = []
  read.on("data", (chunk: Buffer) => {
    let from = 0
    for (let at = chunk.indexOf(0); at !== -1; at = chunk.indexOf(0, from)) {
      take(Buffer.concat([...pieces, chunk.subarray(from, at)]).toString("utf8"))
      pieces = []
      from = at + 1
    }
    if (from < chunk.length) pieces.push(chunk.subarray(from))
  })

  return {
    send: (method, params = {}, session) =>
      new Promise((resolve, reject) => {
        if (over !== undefined) return reject(over)
        const id = ++count
        waiting.set(id, { resolve, reject, session })
        write.write(`${JSON.stringify({ id, method, params, ...(session === undefined ? {} : { sessionId: session }) })}\0`)
      }),
    listen: (listener) => void listeners.push(listener),
    end: async () => {
      // It takes its files away, and closing the pipe alone does not make it
      if (over === undefined) write.write(`${JSON.stringify({ id: ++count, method: "Browser.close" })}\0`)
      const kill = setTimeout(() => child.kill("SIGKILL"), longestEnd)
      await ended
      clearTimeout(kill)
      write.destroy()
    },
    kill: async () => {
      child.kill("SIGKILL")
      await ended
      write.destroy()
    }
  }
}
