import { teamRoles } from "../schema/ids.ts"
import type { TeamRole } from "../schema/ids.ts"

// Who runs a program. A role is known by its session and never by what it says of itself: there is no `--as`.

export type ChatTool = "claude" | "codex"

export type Caller =
  /** A person at a terminal. */
  | { readonly _tag: "Owner"; readonly inputIsTerminal: boolean }
  /** The chat that is registered in `controller.yaml`. */
  | { readonly _tag: "Controller"; readonly tool: ChatTool; readonly chat: string }
  /** Another chat: it may read, and answers nothing. */
  | { readonly _tag: "Chat"; readonly chats: ReadonlyArray<{ readonly tool: ChatTool; readonly id: string }> }
  /** A session of dsh. The host fills this in from the session that calls. */
  | {
    readonly _tag: "Role"
    readonly role: TeamRole
    readonly address: string
    readonly session: string
    /** The change that the session is about, or that a CTO is writing itself. */
    readonly change?: string
  }
  /** The plugin of mstack in dsh, or a job that it started. */
  | { readonly _tag: "Supervisor" }
  /** launchd, systemd, a hook, a script with no terminal. */
  | { readonly _tag: "Service" }

export const who = ["owner", "controller", "chat", "supervisor", "service", ...teamRoles] as const
export type Who = (typeof who)[number]

export const nameOf = (caller: Caller): Who => {
  switch (caller._tag) {
    case "Owner":
      return "owner"
    case "Controller":
      return "controller"
    case "Chat":
      return "chat"
    case "Role":
      return caller.role
    case "Supervisor":
      return "supervisor"
    case "Service":
      return "service"
  }
}

// ---- groups that the contracts use

export const ctos = ["general-cto", "line-cto", "infrastructure-cto"] as const
/** The owner's side: a terminal, and the registered chat. */
export const ownerSide = ["owner", "controller"] as const
/** Whoever can run a program from a shell of the owner. */
export const anyShell = ["owner", "controller", "chat", "supervisor", "service"] as const
export const everybody = who

// ---- the marks in the environment

/** In the shell of a session, in what it starts, and in the runs of the checks. */
export const sessionVariable = "MSTACK_SESSION"
/** Set by mstack itself: for the jobs of the supervisor, and when a command goes through SSH. */
export const callerVariable = "MSTACK_CALLER"

export interface SessionMark {
  readonly session: string
  readonly address: string
  readonly project: string
}

/**
 * `<session>:<address>:<project's folder>`. The folder is encoded: a program is found by its mark in a list where only
 * a space says where the mark ends.
 */
export const writeSessionMark = (mark: SessionMark): string => `${mark.session}:${mark.address}:${encodeURIComponent(mark.project)}`

export const readSessionMark = (text: string): SessionMark | undefined => {
  const found = /^([^:\s]+):([^:\s]+):([^:\s]+)$/.exec(text)
  if (found === null) return undefined
  try {
    return { session: found[1]!, address: found[2]!, project: decodeURIComponent(found[3]!) }
  } catch {
    return undefined
  }
}

/**
 * What a command carries to the server, because the id of a chat does not cross SSH. It was checked before it left.
 * Undefined for a role: it is known by its session, and dsh runs on the computer of the project.
 */
export const writeCaller = (caller: Caller): string | undefined => {
  switch (caller._tag) {
    case "Owner":
      return `owner${caller.inputIsTerminal ? ":terminal" : ""}`
    case "Controller":
      return `controller:${caller.tool}:${caller.chat}`
    case "Chat":
      return `chat:${caller.chats.map(({ id, tool }) => `${tool}=${encodeURIComponent(id)}`).join(",")}`
    case "Supervisor":
      return "supervisor"
    case "Service":
      return "service"
    case "Role":
      return undefined
  }
}

const readCaller = (text: string): Caller | undefined => {
  const [kind, tool, ...rest] = text.split(":")
  if (kind === "service") return { _tag: "Service" }
  if (kind === "chat") {
    const chats = (tool ?? "").split(",").flatMap((one) => {
      const [name, id] = one.split("=")
      return (name === "claude" || name === "codex") && id !== undefined ? [{ tool: name, id: decodeURIComponent(id) } as const] : []
    })
    return { _tag: "Chat", chats }
  }
  if (kind === "owner") return { _tag: "Owner", inputIsTerminal: tool === "terminal" }
  if (kind === "supervisor") return { _tag: "Supervisor" }
  if (kind === "controller" && (tool === "claude" || tool === "codex")) {
    return { _tag: "Controller", tool, chat: rest.join(":") }
  }
  return undefined
}

export interface Surroundings {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly inputIsTerminal: boolean
  /** Of any of the three: a person sees what the program does. */
  readonly anyTerminal: boolean
  readonly registered: { readonly tool: ChatTool; readonly id: string } | undefined
}

export type Found = Caller | { readonly _tag: "InsideSession"; readonly mark: SessionMark | undefined }

const chatVariables = [["claude", "CLAUDE_CODE_SESSION_ID"], ["codex", "CODEX_THREAD_ID"]] as const

export const findCaller = ({ anyTerminal, env, inputIsTerminal, registered }: Surroundings): Found => {
  const mark = env[sessionVariable]
  if (mark !== undefined && mark !== "") return { _tag: "InsideSession", mark: readSessionMark(mark) }
  const given = readCaller(env[callerVariable] ?? "")
  if (given !== undefined) return given
  // Both can be set, when one was opened from the other
  const chats = chatVariables.flatMap(([tool, name]) => {
    const id = env[name]
    return id === undefined || id === "" ? [] : [{ tool, id }]
  })
  const mine = chats.find((one) => one.tool === registered?.tool && one.id === registered.id)
  if (mine !== undefined) return { _tag: "Controller", tool: mine.tool, chat: mine.id }
  if (chats.length > 0) return { _tag: "Chat", chats }
  return anyTerminal ? { _tag: "Owner", inputIsTerminal } : { _tag: "Service" }
}

/**
 * What only the owner does by hand: the accounts, and the steps of a move.
 * With no words, a person has to be at the keyboard. With words, they come from the registered chat.
 */
export const isTheOwner = (caller: Caller, words: string | undefined): boolean =>
  words === undefined || words.trim() === ""
    ? caller._tag === "Owner" && caller.inputIsTerminal
    : caller._tag === "Controller"
