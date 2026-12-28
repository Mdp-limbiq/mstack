import { Effect, Layer, Stream } from "effect"
import { appendFileSync } from "node:fs"
import { layerMachineStore } from "../../../../test/support/store.ts"
import type { AnyProgram } from "../../../core/program/contract.ts"
import { runAsProcess } from "../../../core/program/shell.ts"
import { Remote } from "../../../core/services/remote.ts"
import type { RemoteOutput } from "../../../core/services/remote.ts"
import { layerAskFrom } from "../../../notifier/ask.ts"
import { chatFiles } from "../../../notifier/layers.ts"
import { importModule } from "../../../modules.ts"
import accountPool from "../../account/pool.ts"
import accountUse from "../../account/use.ts"
import answer from "../../answer.ts"
import inbox from "../../inbox.ts"
import init from "../../init.ts"
import request from "../../request.ts"
import send from "../../send.ts"

// `mstack <program>` of the owner's computer as a real process, whose server is a file: what arrives there is a line of
// `SERVER`. It has one decision that waits.

const item = {
  project: "as-it-is-there",
  mark: `decision/2026-12-23-del-servidor@${"0".repeat(16)}`,
  class: "decision",
  text: "¿Del servidor?",
  since: "2026-12-23T10:00:00.000Z",
  next: "mstack answer 2026-12-23-del-servidor --option <A|B|other>",
  more: 0
}
const remote = Layer.succeed(Remote, {
  run: ({ args, caller, program, project, writes }) => {
    appendFileSync(process.env["SERVER"]!, `${JSON.stringify({ project: project.name, program, args, caller: caller._tag, writes })}\n`)
    const says = program === "inbox" && args.includes("--json") ? item : program === "progress" ? { project: "x", line: "En marcha: 0" } : "from the server"
    return Stream.fromIterable<RemoteOutput>([{ _tag: "Out", bytes: Buffer.from(`${JSON.stringify(says)}\n`) }, { _tag: "End", code: 0 }])
  },
  version: () => Effect.succeed("2.0.0"),
  sendPending: () => Effect.succeed([])
})

const layerAsk = layerAskFrom((path) => (path === "remote/index" ? Promise.resolve({ default: remote }) : importModule(path)))
const [name, ...args] = process.argv.slice(2)
// Nothing of a project of a server is opened here, so what is of this computer is enough
const programs: Readonly<Record<string, AnyProgram>> = {
  "account pool": accountPool,
  "account use": accountUse,
  answer,
  init,
  request,
  send,
  inbox: { ...inbox, layer: Layer.mergeAll(layerMachineStore, chatFiles, layerAsk) } as unknown as AnyProgram
}
runAsProcess(programs[name!]!, { args, remote: async () => remote })
