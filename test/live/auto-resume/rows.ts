import type { Config } from "@deepseek-ai/dsh-session-auto-resume"
import { printYaml } from "../../../src/core/schema/codec.ts"

// What the trial adds to the profile of mstack, over it: dsh takes it with `--patch`, and the profile stays as it is.

/** The four that its session controller needs, of the ones that only the web composition of dsh has. */
export const needed = [
  { id: "workspace", name: "@deepseek-ai/dsh-workspace" },
  { id: "connection", name: "@deepseek-ai/dsh-client-connection" },
  { id: "file-upload", name: "@deepseek-ai/dsh-client-file-upload" },
  { id: "session-controller", name: "@deepseek-ai/dsh-api-session-controller" }
] as const
export type Needed = typeof needed[number]["id"]

/** Not needed: with it there is a port, so what looks at the ports has something to find. */
const server = { id: "webserver", name: "@deepseek-ai/dsh-host-webserver", config: { host: "127.0.0.1", port: 0, compression: "none" } }

export interface Rows {
  readonly config?: Partial<Config>
  /** One that is left out. */
  readonly without?: Needed
  readonly withServer?: boolean
}

export const patchOf = ({ config = {}, without, withServer = false }: Rows) =>
  printYaml([{
    insert: [
      ...needed.filter(({ id }) => id !== without),
      ...withServer ? [server] : [],
      { id: "session-auto-resume", name: "@deepseek-ai/dsh-session-auto-resume", config }
    ]
  }])

/** It resumes at once, whatever happened before. With what it brings, a dsh that lasted less than a minute asks a person. */
export const always = { policy: "resume", unsettledPolicy: "resume" } as const
export const asks = { policy: "ask", unsettledPolicy: "ask" } as const
