import { Effect } from "effect"
import { join } from "node:path"
import { sheetSlot } from "../product/user.ts"
import { MachineStore, Store } from "../services/store.ts"
import { OwnerText } from "../services/owner-text.ts"
import { Files } from "../services/platform.ts"
import { Place } from "../program/place.ts"
import type { ChatTool } from "../program/caller.ts"
import type { ControllerFolder } from "../program/place.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord } from "../services/records.ts"
import { fact } from "./known.ts"
import type { Known } from "./known.ts"
import { modelsNow } from "./missing-models.ts"
import { sinceOf } from "./since.ts"
import type { Slots } from "./template.ts"
import { bullets, capital, code, count, cut, inline } from "./words.ts"

// The slots of the owner's chat.

/** The lease that `mstack wait` holds in `machine.db`, by the id of the chat that it wakes. */
export const waitLease = (chat: string): string => `wait/${chat}`

/** The most that the owner adds to how they are written to. */
const mostStyle = 150

/** What mstack says of how to write to the owner, and what the owner added. */
export const styleOf = Effect.fnUntraced(function*(folder: string | undefined) {
  const style = yield* (yield* OwnerText).group("style")
  if (folder === undefined) return fact(style, "src/owner-text")
  const path = join(folder, "owner-style.md")
  const added = (yield* (yield* Files).readIfThere(path))?.trim() ?? ""
  return added === "" ? fact(style, "src/owner-text") : fact(`${style}\n${cut(added, mostStyle, path)}`, `src/owner-text, ${path}`)
})

export const waitSteps = {
  /** Only there a command in the background wakes the chat when it ends. */
  claude:
    "Make sure that the wait is running: `mstack wait`, as a background command. Then end your turn. You spend nothing until something needs the owner or your judgment.",
  codex: "Then end your turn: there is nothing to leave running. A message wakes you when something needs the owner or your judgment, and until then you spend nothing."
} as const

const requestsNow = (requests: ReadonlyArray<KeptRecord<"request">>) => {
  const done = requests.filter(({ value }) => value.header.state === "done").map(({ id }) => code(`request/${id}`))
  if (done.length === 0) return []
  return [done.length === 1
    ? `One finished request waits for you to try it: ${done[0]}.`
    : `${capital(count(done.length))} finished requests wait for you to try them: ${inline(done)}.`]
}

const decisionsNow = Effect.gen(function*() {
  const store = yield* Store
  const asked = (yield* (yield* Records).list("decision")).filter(({ value }) => value.header.state === "asked").map(({ id }) => `decision/${id}`)
  const seen = new Set((yield* store.rows("shown")).map(({ item }) => item))
  const [next, ...others] = asked.filter((one) => !seen.has(one))
  const shown = asked.filter((one) => seen.has(one))
  const after = others.length === 0 ? "" : ` ${capital(count(others.length))} more wait${others.length === 1 ? "s" : ""} after it.`
  return [
    ...(next === undefined ? [] : [`One decision was not shown yet: ${code(next)}.${after}`]),
    ...(shown.length === 0 ? [] : [`The owner saw and did not answer: ${inline(shown.map(code))}.`])
  ]
})

/** Of the chat, and not of a project. A portfolio says it once. */
export const waitSays = { runs: "The wait is running.", stopped: "The wait is not running." } as const
export const nothingWaits = "Nothing waits for the owner."

export const waitNow = Effect.fnUntraced(function*(folder: ControllerFolder | undefined, now: string) {
  if (folder?.chat?.tool !== "claude") return []
  const lease = yield* (yield* MachineStore).row("lease", { name: waitLease(folder.chat.id) })
  return [lease !== undefined && lease.expires_at > now ? waitSays.runs : waitSays.stopped]
})

/**
 * `asking`: the registered chat, when it is the one that asks. On a server it is all that is known of it: its folder is on
 * the owner's computer.
 */
export const controllerSlots = Effect.fnUntraced(function*(known: Known, asking: { readonly tool: ChatTool } | undefined) {
  const folder = yield* (yield* Place).controller
  const at = folder?.folder ?? known.place.controller
  const tool = asking?.tool ?? folder?.chat?.tool
  /** The chat was found to be the registered one where its folder is, and that is another computer. */
  const isAway = asking !== undefined && folder === undefined
  const requests = yield* (yield* Records).list("request")
  // A draft is not work yet: until the owner confirms the first request, the team is still being chosen
  const isStarted = requests.some(({ value }) => value.header.state !== "draft" && value.header.state !== "withdrawn")
  const models = yield* modelsNow(known.project, isStarted)
  const lines = [...requestsNow(requests), ...yield* decisionsNow, ...yield* waitNow(folder, known.now)]
  if (models !== "") lines.unshift(models)

  const slots: Slots = {
    "project.name": known.slots["project.name"],
    "project.goal": known.slots["project.goal"],
    "project.environments": known.slots["project.environments"],
    "project.where": isAway ? fact("a server, and not the computer of this chat", "who asks") : known.slots["project.where"],
    "controller.folder": isAway ? fact("the one where this chat is open", "who asks") : at === undefined ? undefined : fact(at, "controller.yaml"),
    "product.sheet": yield* sheetSlot(known),
    "owner.style": yield* styleOf(isAway ? undefined : at),
    "wait.step": tool === undefined ? undefined : fact(waitSteps[tool], "the tool of the chat"),
    since: yield* sinceOf(known),
    now: fact(lines.length === 0 ? `- ${nothingWaits}` : bullets(lines), "the records and the state")
  }
  return { slots }
})
