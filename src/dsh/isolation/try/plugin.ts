// What dsh loads in a trial: it opens one session, gives it a message, runs a check as mstack does, and ends dsh.
import type { Context } from "@deepseek-ai/cordis"
import type {} from "@deepseek-ai/cordis-plugin-loader"
import type {} from "@deepseek-ai/dsh-agent"
import { createUserMessage } from "@deepseek-ai/dsh-llm"
import * as McpClient from "@deepseek-ai/dsh-mcp-client"
import type {} from "@deepseek-ai/dsh-permission-presets"
import { SessionId } from "@deepseek-ai/dsh-session"
import { execFile } from "node:child_process"
import { rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { closedCommand } from "../server.ts"
import type { Command } from "../server.ts"

export const name = "try-secrets"
export const inject = ["agents", "loader", "permissionPresets", "sandbox", "tools"]

export interface TryConfig {
  readonly workspace: string
  readonly message: string
  readonly check: Command
  readonly server: Command
  /** Whether the server gets the rule, or starts as dsh starts it. */
  readonly closed: boolean
  /** Links of the workspace. Each one leads to `to` from when the call that asks for it was looked at, before it starts. */
  readonly turned: { readonly links: ReadonlyArray<string>; readonly to: string }
  readonly pidFile: string
  readonly resultFile: string
}

export interface TryResult {
  readonly tools: ReadonlyArray<string>
  readonly check: string
  readonly failure?: string
}

const runCheck = async (ctx: Context, { check, workspace }: TryConfig) => {
  const { argv: [program, ...args] } = await ctx.sandbox.confine(check, { mode: "workspace-write", workspaceRoot: workspace })
  return new Promise<string>((done) =>
    execFile(program!, args, { cwd: workspace }, (_error, stdout, stderr) => done(stdout + stderr))
  )
}

const trial = async (ctx: Context, config: TryConfig): Promise<TryResult> => {
  const { server: [program, ...args], workspace } = config
  const command = config.closed ? await closedCommand(ctx.sandbox, config.server, workspace) : { command: program, args: [...args] }
  await ctx.plugin(McpClient, McpClient.Config({
    transport: "stdio",
    serverName: "reader",
    cwd: workspace,
    failOnStartupError: true,
    ...command
  }))
  const { agent } = await ctx.agents.create({
    sessionId: SessionId("role"),
    meta: { cwd: workspace },
    agentOptions: { provider: "scripted", model: "m1" },
    setup: (_agentContext, opened) => ctx.permissionPresets.set(opened.session, "workspace-write")
  })
  // A role does the same with a job that changes the link all the time, and gets one answer in ten. The guards are asked in
  // the order in which they came, so this one is after the one of mstack
  ctx.tools.guard(({ arguments: asked }) => {
    const { path } = (asked ?? {}) as { readonly path?: unknown }
    const link = config.turned.links.find((each) => each === path)
    if (link !== undefined) {
      rmSync(join(workspace, link))
      symlinkSync(config.turned.to, join(workspace, link))
    }
    return undefined
  })
  const childEnded = new Promise<void>((done) => {
    ctx.on("session/event", (session, event) => {
      if (session.header.parentSession === agent.session.id && event.type === "turn/end") done()
    })
  })
  agent.followup(createUserMessage({ content: [{ type: "text", text: config.message }], source: { kind: "user" } }))
  await childEnded
  await agent.whenIdle()
  return { tools: ctx.tools.getAll(agent).map((tool) => tool.name), check: await runCheck(ctx, config) }
}

export const apply = (ctx: Context, config: TryConfig): void => {
  writeFileSync(config.pidFile, String(process.pid))
  const end = (result: TryResult) => {
    writeFileSync(config.resultFile, JSON.stringify(result))
    process.kill(process.pid, "SIGTERM")
  }
  void ctx.loader.await()
    .then(() => trial(ctx, config))
    .then(end, (error: unknown) => end({ tools: [], check: "", failure: error instanceof Error ? String(error.stack) : String(error) }))
}
