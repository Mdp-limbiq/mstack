import type { SubprocessHandle, SubprocessSpawnSpec } from "@deepseek-ai/dsh-subprocess"
import { LocalSubprocessRuntime } from "@deepseek-ai/dsh-subprocess-local"
import { basename } from "node:path"
import { secretPlaces } from "./denied.ts"
import { searchCommand } from "./sandbox.ts"

/**
 * The programs of dsh. `grep` and `glob` start ripgrep here with no sandbox, and it looks for the folder by itself: a role
 * that puts a link in its place after `search.ts` looked at it would get what the link leads to. So ripgrep runs with the
 * secrets closed. It takes the place of the row `subprocess`.
 */
export default class ClosedPrograms extends LocalSubprocessRuntime {
  override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    // Who asks for a sandbox gives the command with it, and there the program is another one
    if (basename(spec.argv[0] ?? "") !== "rg") return super.spawn(spec)
    return super.spawn({ ...spec, argv: searchCommand(spec.argv, secretPlaces()) })
  }
}
