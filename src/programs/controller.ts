import { Effect } from "effect"
import { registerChat } from "../core/owner/index.ts"
import { program } from "../core/program/contract.ts"
import { controller } from "../core/program/contracts/controller.ts"
import { hooksMissing } from "../notifier/chat-file.ts"
import type { HookEvent } from "../notifier/chat-file.ts"
import { layerSystem } from "../platform/layer.ts"
import { limitsOf, writeLimits } from "./setup/narrow.ts"

/** The one of the end of an answer did not run yet in a chat that is in its first one. */
const missingHooks = (events: ReadonlyArray<HookEvent>) => {
  if (events.length === 0) return []
  const what = `${events.map((one) => `\`${one}\``).join(", ")}: ${events.length === 1 ? "a hook" : "hooks"} that did not run in this chat`
  return [
    events.length === 1 && events[0] === "stop"
      ? { what, fix: "nothing in the first answer of a chat: it runs when the answer ends. Later, `mstack setup --install`, and open the chat again" }
      : { what, fix: "mstack setup --install, and open the chat again" }
  ]
}

const saysLimits = ({ adds, file, keeps, written }: { readonly file: string; readonly adds: ReadonlyArray<string>; readonly keeps: ReadonlyArray<string>; readonly written: boolean }) => [
  adds.length === 0 ? `limits: ${file} has them` : `limits: ${written ? "written in" : "for"} ${file}\n${adds.map((one) => `  ${one}`).join("\n")}`,
  ...(keeps.length === 0 ? [] : [`  What the owner had there stays, and lets this chat do more: ${keeps.join(", ")}`]),
  ...(written && adds.length > 0 ? ["  Open the chat again: an application reads its settings when it starts"] : [])
]

export default program(controller, {
  here: {
    run: Effect.fnUntraced(function*({ host, narrow, project = [], tool }) {
      const its = yield* registerChat({ tool, host, projects: project })
      const limits = yield* limitsOf(tool, its.projects)
      if (narrow === true) yield* writeLimits(limits)
      return {
        ...its,
        missing: [...its.missing, ...missingHooks(yield* hooksMissing(tool, its.chat))],
        limits: limits.map(({ adds, file, keeps }) => ({ file, adds, keeps, written: narrow === true || adds.length === 0 }))
      }
    }),
    print: ({ chat, limits, missing, projects, replaced }) =>
      [
        `This chat (${chat}) is the controller of ${projects.join(", ")}`,
        ...(replaced === null ? [] : [`It takes the place of the chat ${replaced}`]),
        ...missing.map(({ fix, what }) => `missing: ${what}\n  ${fix}`),
        ...limits.flatMap(saysLimits),
        ...(limits.every(({ written }) => written) ? [] : [
          "The owner approves releases in this chat, so its settings should let it run only what mstack needs. Show him that list and ask him. When he says yes: the same command, with `--narrow`"
        ])
      ].join("\n")
  }
}, layerSystem)
