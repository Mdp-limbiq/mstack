import type { SandboxProvider } from "@deepseek-ai/dsh-sandbox"

/** A program, and what it is started with. */
export type Command = readonly [program: string, ...args: ReadonlyArray<string>]

/**
 * The command of a program that dsh starts with no sandbox, such as a server of its MCP client, with the rule that the
 * shell of a role has: it writes in `folder` and in the temporary folders, and reads no secret.
 *
 *   ctx.plugin(McpClient, { transport: "stdio", serverName, cwd: folder, ...(await closedCommand(ctx.sandbox, command, folder)) })
 *
 * It is made when the program is going to start, and not kept: on Linux it closes what exists at that moment.
 */
export const closedCommand = async (
  sandbox: SandboxProvider,
  command: Command,
  folder: string
): Promise<{ readonly command: string; readonly args: Array<string> }> => {
  const { argv: [program, ...args], enforcement } = await sandbox.confine(command, {
    mode: "workspace-write",
    workspaceRoot: folder
  })
  if (program === undefined || enforcement !== "full") throw new Error(`the sandbox cannot hold the whole rule for ${command[0]}`)
  return { command: program, args }
}
