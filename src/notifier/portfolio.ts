import { Effect, Stream } from "effect"
import { closesIn } from "../core/owner/index.ts"
import { partOf, portfolioBrief } from "../core/guidance/index.ts"
import type { ChatTool } from "../core/program/caller.ts"
import { brief } from "../core/program/contracts/brief.ts"
import type { ControllerFolder } from "../core/program/place.ts"
import { Address } from "../core/schema/address.ts"
import { ownerText } from "../owner-text/index.ts"
import { Ask } from "./ask.ts"
import { each } from "./several.ts"
import { languageOf } from "./texts.ts"

const controller = Address.make("controller")

/** The prompt of a chat with several projects. One that cannot be read is named in it, and hides no other one. */
export const briefOfSeveral = Effect.fnUntraced(function*({ chat, folder, projects }: ControllerFolder, tool: ChatTool | undefined) {
  const { ask } = yield* Ask
  // As the chat of that folder: one with a controller of its own is not its project
  const isIts = yield* closesIn({ _tag: "Controller", tool: tool ?? "claude", chat: chat?.id ?? "" })
  // Not as the chat, that is the one of the portfolio and not of each project
  const { read, unread } = yield* each(projects, (project) =>
    Stream.runCollect(ask(brief, "only", { address: controller }, { caller: { _tag: "Service" }, project })).pipe(
      Effect.map((parts) => [{ name: project.name, part: partOf(parts.join("\n")) }])
    ), true)
  const parts = projects.map((project) => ({
    name: project.name,
    isOnlyRead: !isIts(project),
    part: read.find(({ name }) => name === project.name)?.part
      ?? { unread: unread.find((one) => one.project === project.name)?.says ?? "it gave nothing" }
  }))
  const language = yield* languageOf(projects.find(({ host }) => host === null))
  return yield* portfolioBrief({ folder, tool, projects: parts }).pipe(Effect.provide(ownerText(language)))
})
