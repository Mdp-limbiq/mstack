import type { ToolDefinition } from "@deepseek-ai/dsh-tools"
import { Effect } from "effect"
import { contracts } from "../../core/program/contracts/index.ts"
import { runTool, toolsOfRole } from "../../core/program/tool.ts"
import type { ToolShape } from "../../core/program/tool.ts"
import type { SessionPlan } from "../../core/services/host.ts"
import { filledFor } from "./filled.ts"
import { Programs } from "./programs.ts"

// The tools of mstack that a session has: the ones of its role in 08-roles.md, that are the programs of 01-programs.md.

const callTool = Effect.fnUntraced(function*(plan: SessionPlan, shape: ToolShape, given: unknown) {
  const { load } = yield* Programs
  const program = yield* load(shape.program)
  const { address, change, role, session } = plan
  return yield* runTool(program, {
    word: shape.word,
    given,
    filled: shape.filled.length === 0 ? {} : yield* filledFor(shape.program, plan),
    caller: { _tag: "Role", role, address, session, ...(change === null ? {} : { change }) }
  })
}, Effect.catch((error) => Effect.succeed({ code: 3 as const, text: error.message })))

/** `run` is how the host runs one, with all its services: what a program needs is known only by itself. */
export const toolsFor = (
  plan: SessionPlan,
  run: (tool: ReturnType<typeof callTool>, signal: AbortSignal) => Promise<{ readonly text: string }>
): ReadonlyArray<ToolDefinition> =>
  toolsOfRole(contracts, plan.role).map((shape): ToolDefinition => ({
    name: shape.name,
    description: shape.description,
    parameters: { ...shape.inputSchema },
    host: "independent",
    output: { schema: { type: "string" }, render: (_args, text) => [{ type: "text", text: String(text) }] },
    // A refusal is an answer too: the role reads it and goes on
    execute: async (args, { agent, signal }) => {
      // Only the session with this address speaks for it, and not a subagent of it
      if (agent?.id !== String(plan.session)) throw new Error(`${shape.name} is of ${plan.address}, and this session has no address`)
      return (await run(callTool(plan, shape, args), signal)).text
    }
  }))
