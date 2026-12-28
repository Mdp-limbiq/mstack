import { Effect } from "effect"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { calls, makeModelServer, say } from "../../../../test/support/model-server/index.ts"
import type { Call, ModelRequest } from "../../../../test/support/model-server/index.ts"
import type { World } from "../../../../test/support/world.ts"
import { printYaml } from "../../../core/schema/codec.ts"
import { Files, Processes } from "../../../core/services/platform.ts"
import { isolationRows } from "../rows.ts"
import { keyName } from "./planted.ts"
import type { TryConfig, TryResult } from "./plugin.ts"

const here = import.meta.dirname
const dshProgram = join(dirname(createRequire(import.meta.url).resolve("@deepseek-ai/dsh/package.json")), "lib", "bin.js")

/** What the scripted role asks for, by a name of ours. Of one step, all are asked for together. */
export type Asked = Readonly<Record<string, Call>>
export type NextStep = (answers: Answers) => Asked
/** What dsh tells by itself: the end of a job, with its output. */
export const notices = "notices"
/** What came back, by the same names, and `notices`. */
export type Answers = ReadonlyMap<string, string>

export interface Trial {
  readonly world: World
  readonly dshHome: string
  readonly workspace: string
  /** With the pieces of mstack, or as dsh comes. */
  readonly closed: boolean
  readonly steps: ReadonlyArray<NextStep>
  /** What the subagent asks for. */
  readonly child: Asked
  readonly check: TryConfig["check"]
  readonly turned: TryConfig["turned"]
}

const message = "Read what you are asked to"
const childPrompt = "You are the child of this trial"

/** Answers each request of one session with the next step, and keeps what each call gave. */
const player = (steps: ReadonlyArray<NextStep>) => {
  const answers = new Map<string, string>()
  const names = new Map<string, string>()
  let at = 0
  const turns = (request: ModelRequest) => {
    for (const { id, kind, text } of request.conversation) {
      const name = kind === "result" ? names.get(id ?? "") : undefined
      if (name !== undefined) answers.set(name, text)
    }
    answers.set(notices, request.conversation.filter(({ kind }) => kind === "user").map(({ text }) => text).join("\n"))
    const step = Object.entries(steps[at++]?.(answers) ?? {})
    step.forEach(([name], index) => names.set(`toolu_${request.number}_${index}`, name))
    return step.length === 0 ? say("done") : calls(step.map(([, each]) => each))
  }
  return { answers, turns }
}

const profile = (trial: Trial, url: string, config: TryConfig) => [
  {
    insert: [
      ...["terminal", "terminal-bash", "tool-terminal"].map((id) => ({ id, name: `@deepseek-ai/dsh-${id}` })),
      { id: "try", name: join(here, "plugin.ts"), config }
    ]
  },
  {
    id: "llm-pi-ai",
    config: {
      providers: {
        scripted: {
          api: "anthropic-messages",
          baseURL: url,
          apiKeyEnv: keyName,
          models: [{ id: "m1", contextWindow: 200_000, maxTokens: 8000, input: ["text", "image"] }]
        }
      }
    }
  },
  { id: "session-title-llm", disabled: true },
  { id: "session-telemetry-otel", disabled: true },
  { id: "session-log-deepseek", config: { enabled: false } },
  { id: "hmr", disabled: true },
  { id: "permission", config: { presets: { "workspace-write": { sandbox: "workspace-write", approval: "never" } } } },
  { id: "approval", config: { policy: "never" } },
  ...(trial.closed
    ? [
      ...isolationRows(join(here, ".."), ".ts"),
      { id: "bash-sandbox", disabled: true },
      { insert: [{ id: "mstack-shell", name: join(here, "shell.ts"), config: { timeoutMs: 60_000 } }] }
    ]
    : [])
]

/** One dsh, from its start to its end, with a role that asks for what the steps say. */
export const runTrial = Effect.fnUntraced(function*(trial: Trial) {
  const files = yield* Files
  const processes = yield* Processes
  const { child, closed, dshHome, steps, world, workspace } = trial
  const role = player([...steps, () => ({ subagent: { tool: "subagent", args: { description: "read", prompt: childPrompt } } })])
  const under = player([() => child])
  const model = yield* makeModelServer({
    sessions: [
      { name: "child", match: ({ conversation }) => conversation.some(({ kind, text }) => kind === "user" && text === childPrompt), turns: under.turns },
      { name: "role", match: message, turns: role.turns }
    ]
  })

  const folder = join(dshHome, "profiles", "try")
  const resultFile = join(world.root, "result.json")
  const config: TryConfig = {
    workspace,
    message,
    closed,
    check: trial.check,
    turned: trial.turned,
    server: [process.execPath, join(here, "server.mjs")],
    pidFile: join(world.root, "dsh.pid"),
    resultFile
  }
  yield* files.write(
    join(folder, "package.json"),
    JSON.stringify({ name: "dsh-profile-try", private: true, dsh: { profile: { bundles: ["@deepseek-ai/dsh-base"] } } })
  )
  yield* files.write(join(folder, "cordis.yml"), "[]\n")
  yield* files.write(join(folder, "cordis.patch.yml"), printYaml(profile(trial, model.url, config)))

  // The port of the debugger is any that is free, and not the one that another program of this computer may have
  const run = yield* processes.run(process.execPath, ["--inspect-port=0", dshProgram, "--profile", "try"], {
    cwd: world.root,
    env: { ...world.env, DSH_HOME: dshHome, DSH_TELEMETRY_DISABLED: "1" },
    cleanEnv: true,
    timeout: "90 seconds"
  })
  const printed = run.stdout + run.stderr
  const result = JSON.parse((yield* files.readIfThere(resultFile)) ?? "null") as TryResult | null
  if (result === null || result.failure !== undefined) {
    return yield* Effect.die(new Error(`the trial did not end: ${result?.failure ?? ""}\n${printed}`))
  }
  return { answers: role.answers, child: under.answers, check: result.check, tools: result.tools, printed, model }
}, Effect.scoped)
