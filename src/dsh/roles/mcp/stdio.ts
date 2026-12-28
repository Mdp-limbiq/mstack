import { createInterface } from "node:readline"

// A server of MCP over its standard input and output: one message of JSON in each line. mstack has two of its own, and
// they run inside the sandbox of a session, so they are started by themselves and load nothing of the rest of mstack.

export type Content =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string }

export interface Field {
  readonly type: "string" | "number" | "boolean"
  readonly description: string
  readonly optional?: true
}

type ValueOf<F extends Field> = { string: string; number: number; boolean: boolean }[F["type"]]
export type Given<F extends Readonly<Record<string, Field>>> =
  & { readonly [K in keyof F as F[K] extends { optional: true } ? never : K]: ValueOf<F[K]> }
  & { readonly [K in keyof F as F[K] extends { optional: true } ? K : never]?: ValueOf<F[K]> }

export interface Tool {
  readonly name: string
  readonly description: string
  readonly fields: Readonly<Record<string, Field>>
  /** It changes nothing outside of the tool. */
  readonly reads: boolean
  readonly run: (given: never) => Promise<string | ReadonlyArray<Content>>
}

/** With the types of its fields in `run`. */
export const tool = <const F extends Readonly<Record<string, Field>>>(
  its: Omit<Tool, "fields" | "run"> & { readonly fields: F; readonly run: (given: Given<F>) => Promise<string | ReadonlyArray<Content>> }
): Tool => its as Tool

/** The program that a server drives, and its version. */
export interface Driven {
  readonly program: string
  readonly version: string
}

export interface Server {
  readonly name: string
  readonly tools: ReadonlyArray<Tool>
  /** Starts what it drives and says what it is. Only when mstack asks whether it works: a session starts it with its first tool. */
  readonly probe: () => Promise<Driven>
  readonly end: () => Promise<void>
  /** Stops what a call that did not end was doing, and says how to go on. The next call waits for it. */
  readonly stop: () => Promise<string>
}

/**
 * Of one call, in milliseconds. The client of dsh waits for a minute, and then says only that. A server does one thing after
 * the other, so without this what never ends takes it away for the rest of the session.
 */
export const longestCall = Number(process.env["MSTACK_LONGEST_CALL"] ?? 40_000)
/** Undefined when it did not end in that time. What it says later is of nobody. */
export const within = async <A>(milliseconds: number, work: Promise<A>): Promise<{ readonly value: A } | undefined> => {
  let late: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work.then((value) => ({ value })),
      new Promise<undefined>((resolve) => {
        late = setTimeout(() => resolve(undefined), milliseconds)
      })
    ])
  } finally {
    clearTimeout(late)
    work.catch(() => {})
  }
}

/** With this in its environment, a server of mstack answers only once what it drives works. */
export const probeVariable = "MSTACK_PROBE"
/** In `_meta` of what it answers to `initialize`: the file whose change makes mstack ask again. */
export const programKey = "mstack/program"

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]

const noSuchMethod = -32601
const failed = -32603

interface Asked {
  readonly id?: string | number
  readonly method?: string
  readonly params?: Readonly<Record<string, unknown>>
}

export const reasonOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

const schemaOf = (fields: Tool["fields"]) => ({
  type: "object",
  properties: Object.fromEntries(Object.entries(fields).map(([name, { description, type }]) => [name, { type, description }])),
  required: Object.entries(fields).filter(([, { optional }]) => optional !== true).map(([name]) => name),
  additionalProperties: false
})

/** What is wrong with what it was given, or undefined. */
const wrongIn = (fields: Tool["fields"], given: Readonly<Record<string, unknown>>): string | undefined => {
  for (const name of Object.keys(given)) if (!Object.hasOwn(fields, name)) return `there is no field \`${name}\`: there is ${Object.keys(fields).join(", ") || "none"}`
  for (const [name, { optional, type }] of Object.entries(fields)) {
    const value = given[name]
    if (value === undefined && optional === true) continue
    if (typeof value !== type) return `\`${name}\` has to be a ${type}`
  }
  return undefined
}

export const serve = ({ end, name, probe, stop, tools }: Server, isProbe = process.env[probeVariable] === "1"): void => {
  const say = (message: object) => void process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)

  const callTool = async ({ arguments: given = {}, name: wanted }: { readonly name?: unknown; readonly arguments?: Readonly<Record<string, unknown>> }) => {
    const its = tools.find((one) => one.name === wanted)
    if (its === undefined) throw new Error(`there is no tool ${String(wanted)}`)
    const wrong = wrongIn(its.fields, given)
    if (wrong !== undefined) throw new Error(wrong)
    const ended = await within(longestCall, its.run(given as never))
    if (ended === undefined) throw new Error(`\`${its.name}\` did not end in ${longestCall / 1000} seconds. ${await stop()}`)
    const said = ended.value
    return typeof said === "string" ? [{ type: "text", text: said }] : said
  }

  const answer = async ({ method, params = {} }: Asked): Promise<object | undefined> => {
    switch (method) {
      case "initialize": {
        const driven = isProbe ? await probe() : undefined
        const asked = String(params["protocolVersion"])
        return {
          protocolVersion: versions.includes(asked) ? asked : versions[0],
          capabilities: { tools: {} },
          serverInfo: { name, version: driven?.version ?? "0" },
          ...(driven === undefined ? {} : { _meta: { [programKey]: driven.program } })
        }
      }
      case "ping":
        return {}
      case "tools/list":
        return {
          tools: tools.map((one) => ({
            name: one.name,
            description: one.description,
            inputSchema: schemaOf(one.fields),
            annotations: { readOnlyHint: one.reads }
          }))
        }
      case "tools/call":
        // What a tool could not do is a result, that the model reads
        return callTool(params).then((content) => ({ content }), (error: unknown) => ({ content: [{ type: "text", text: reasonOf(error) }], isError: true }))
      default:
        return undefined
    }
  }

  let ending: Promise<never> | undefined
  const finish = () => ending ??= end().catch((error: unknown) => console.error(reasonOf(error))).then(() => process.exit(0))
  /** One after the other: two calls at once would use one page. */
  let last: Promise<void> = Promise.resolve()
  createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.trim() === "") return
    const asked = JSON.parse(line) as Asked
    const { id } = asked
    if (id === undefined) return
    last = last.then(async () => {
      try {
        const result = await answer(asked)
        say(result === undefined ? { id, error: { code: noSuchMethod, message: `there is no ${asked.method}` } } : { id, result })
      } catch (error) {
        say({ id, error: { code: failed, message: reasonOf(error) } })
      }
    })
  }).on("close", () => void finish())
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void finish())
}
