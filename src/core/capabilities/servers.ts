import { assetPath } from "../program/assets.ts"
import type { TeamRole } from "../schema/ids.ts"
import type { Need } from "../services/capabilities.ts"
import type { Capabilities } from "../schema/records/project.ts"

// The servers of MCP that `capabilities` of `project.yaml` gives to the roles.

export type ServerCommand = readonly [program: string, ...args: ReadonlyArray<string>]

export interface ToolServer {
  /** Its tools are `mcp__<name>__<tool>`. */
  readonly name: string
  readonly need: Need
  /** As it is started, with the ones of mstack in their files. */
  readonly command: ServerCommand
  /** One of mstack, and not of others. */
  readonly isOwn: boolean
  /** As the project wrote it. */
  readonly written: string
  readonly roles: ReadonlyArray<TeamRole>
  /** How many sessions of the computer may use it at once. Undefined: each one has its own. */
  readonly slots: number | undefined
  /** Why it is never started. The rest go on: with no session nobody could correct it. */
  readonly wrong?: string
}

const own = { "mstack-browser": "browser", "mstack-simulator": "simulator" } as const

/** A program of mstack that is started by itself: in the package it is built, and in the repository Node reads it as it is. */
export const fileOf = (name: string): string => {
  try {
    return assetPath(`dsh/servers/${name}.mjs`)
  } catch {
    return assetPath(`src/dsh/roles/mcp/${name}.ts`)
  }
}

const isOwn = ([program]: ServerCommand) => Object.hasOwn(own, program)
const startOf = ([program, ...args]: ServerCommand): ServerCommand =>
  Object.hasOwn(own, program) ? [process.execPath, fileOf(own[program as keyof typeof own]), ...args] : [program, ...args]

/** With a damaged installation there is no such file, and the sessions open without that server. */
const started = (command: ServerCommand, make: () => ServerCommand): Pick<ToolServer, "command" | "wrong" | "written"> => {
  const written = command.join(" ")
  try {
    return { written, command: make() }
  } catch (error) {
    return { written, command, wrong: (error as Error).message }
  }
}

const tools = ["browser", "ios-simulator", "computer-use"] as const
/** There is one device for each slot, and one screen. A browser is of its session. */
const slotsOf = { browser: undefined, "ios-simulator": 1, "computer-use": 1 } as const

/** What dsh takes in the name of a tool, less the two _ that end it there. */
const nameOfServer = /^(?!.*__)[A-Za-z0-9_-]{1,32}$/

const wrongIn = (names: ReadonlyArray<string>, name: string, at: number): string | undefined => {
  if (!nameOfServer.test(name)) return "its name has to be of letters, digits, - and _, with no two _ together, and 32 at most"
  if ((tools as ReadonlyArray<string>).includes(name)) return `its name is the one of a tool of mstack, as ${tools.join(", ")}`
  return names.indexOf(name) === at ? undefined : "another one has its name"
}

export const serversOf = (capabilities: Capabilities = {}): ReadonlyArray<ToolServer> => {
  const connected = capabilities.mcp ?? []
  const names = connected.map(({ name }) => name)
  return [
    ...tools.flatMap((need): ReadonlyArray<ToolServer> => {
      const its = capabilities[need]
      if (its === undefined) return []
      const { command, roles, slots = slotsOf[need] } = its
      return [{ name: need, need, isOwn: isOwn(command), ...started(command, () => startOf(command)), roles, slots }]
    }),
    ...connected.map(({ command, name, roles, writes }, at): ToolServer => {
      const wrong = wrongIn(names, name, at)
      return {
        name,
        need: "mcp",
        isOwn: false,
        ...started(command, () => writes ? startOf(command) : [process.execPath, fileOf("only-reads"), ...startOf(command)]),
        roles,
        slots: undefined,
        ...(wrong === undefined ? {} : { wrong })
      }
    })
  ]
}
