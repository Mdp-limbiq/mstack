import { Context } from "@deepseek-ai/cordis"
import { SandboxUnavailableError } from "@deepseek-ai/dsh-sandbox"
import type { ConfinedArgv, SandboxPolicy, SandboxRunner } from "@deepseek-ai/dsh-sandbox"
import { LocalSandboxProvider } from "@deepseek-ai/dsh-sandbox-local"
import type { Config } from "@deepseek-ai/dsh-sandbox-local"
import { bwrapRunnerArgv } from "@deepseek-ai/dsh-util-bwrap"
import { realpathSync } from "node:fs"
import { secretPlaces } from "./denied.ts"
import type { Place } from "./denied.ts"
import { existing, seen } from "./links.ts"

/** A text in the language of Seatbelt. */
const quoted = (text: string) => `"${text.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"")}"`

/**
 * What Seatbelt is told besides the rule of dsh. The keychain gives a key to any program of the same user through its
 * server, wherever its file is. The certificates are looked at by another one, `trustd`, so https goes on working: tried
 * with curl, git, node (also with `--use-system-ca`), npm, python, NSURLSession and `codesign -s -`.
 *
 * `open` and the events between applications start or drive programs of the owner, that have no sandbox.
 */
const forSeatbelt = (places: ReadonlyArray<Place>) =>
  [
    `(deny file-read* ${places.map(({ kind, path }) => `(${kind === "file" ? "prefix" : "subpath"} ${quoted(path)})`).join(" ")})`,
    `(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name-prefix "com.apple.securityd"))`,
    "(deny lsopen)",
    "(deny appleevent-send)"
  ].join(" ")

const realIfThere = (path: string): ReadonlyArray<string> => {
  try {
    return [realpathSync.native(path)]
  } catch {
    return []
  }
}

/**
 * Only what exists: bubblewrap cannot make a folder where the disk is read-only, and then it starts nothing. And only
 * where a link leads, because it cannot put a folder over a link.
 */
const forBubblewrap = (places: ReadonlyArray<Place>) =>
  [...new Set(existing(places).flatMap(realIfThere))].flatMap((path) => {
    const what = seen(path)
    return what === undefined ? [] : what.isDirectory() ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path]
  })

/** The command that dsh made, with the secrets closed in it. */
export const closeSecrets = (
  runner: SandboxRunner | undefined,
  { argv }: Pick<ConfinedArgv, "argv">,
  mode: SandboxPolicy["mode"],
  places: ReadonlyArray<Place>
): Array<string> => {
  const end = argv.indexOf("--")
  if (runner === "seatbelt" && argv[1] === "-p" && end === 3) {
    return [argv[0]!, "-p", `${argv[2]!} ${forSeatbelt(places)}`, ...argv.slice(end)]
  }
  // What comes last wins, so it goes after the folders of dsh's rule
  if (runner === "bwrap" && end > 0) return [...argv.slice(0, end), ...forBubblewrap(places), ...argv.slice(end)]
  throw new SandboxUnavailableError(mode, `${runner ?? "this way of running"} cannot close a folder to who reads. It needs bubblewrap`)
}

/** A command that only reads, as dsh would confine it, for what dsh starts at once and with no sandbox. */
export const searchCommand = (
  argv: ReadonlyArray<string>,
  places: ReadonlyArray<Place>,
  platform: NodeJS.Platform = process.platform
): Array<string> => {
  const mode = "read-only"
  if (platform === "darwin") {
    return closeSecrets("seatbelt", { argv: ["sandbox-exec", "-p", "(version 1) (allow default) (deny file-write*)", "--", ...argv] }, mode, places)
  }
  // Without bubblewrap the search does not start, and it says so
  return closeSecrets("bwrap", { argv: [...bwrapRunnerArgv({ mode, workspaceRoot: "/" }), "--", ...argv] }, mode, places)
}

/** A command of a role that writes in `folder`, as dsh would confine it, for who has no dsh running: `mstack setup`. */
export const writingCommand = async (
  argv: ReadonlyArray<string>,
  folder: string,
  places: ReadonlyArray<Place>
): Promise<Array<string>> => {
  const sandbox = new LocalSandboxProvider(new Context(), LocalSandboxProvider.Config({}))
  const policy = { mode: "workspace-write", workspaceRoot: folder } as const
  const confined = await sandbox.confine(argv, policy)
  return closeSecrets((await sandbox.describe())?.runner, confined, policy.mode, places)
}

/** The sandbox of dsh, that also closes the secrets. It takes the place of the row `sandbox`. */
export default class ClosedSandbox extends LocalSandboxProvider {
  constructor(ctx: Context, config: Config) {
    super(ctx, config)
    // With this signal Node opens a debugger to any program of the computer, and the keys are in the memory of dsh.
    // Somebody who listens to it takes the place of the debugger
    ctx.effect(() => {
      const nothing = () => {}
      process.on("SIGUSR1", nothing)
      return () => process.off("SIGUSR1", nothing)
    })
  }

  override async confine(argv: ReadonlyArray<string>, policy: SandboxPolicy, signal?: AbortSignal): Promise<ConfinedArgv> {
    const confined = await super.confine(argv, policy, signal)
    const runner = (await this.describe(signal))?.runner
    return { ...confined, argv: closeSecrets(runner, confined, policy.mode, secretPlaces()) }
  }
}
