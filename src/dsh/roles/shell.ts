import { SandboxBashExecutor } from "@deepseek-ai/dsh-bash-sandbox"
import type { ShellExecRequest, ShellExecSpec } from "@deepseek-ai/dsh-shell"
import { sessionVariable, writeSessionMark } from "../../core/program/caller.ts"
import type { SessionPlan } from "../../core/services/host.ts"
import { npmForRoles } from "../isolation/npmrc.ts"

/** Of each open session, by its id in dsh. dsh loads the plugins of mstack from one file, so they share it. */
const marks = new Map<string, string>()

/** What a session starts says whose it is: `mstack` refuses it, and who recovers after a crash finds what was left. */
export const markShell = ({ address, session }: Pick<SessionPlan, "address" | "session">, project: string) => {
  marks.set(session, writeSessionMark({ session, address, project }))
}
export const unmarkShell = (session: string) => void marks.delete(session)
/** The same for its servers. */
export const shellMark = (session: string): Readonly<Record<string, string>> => {
  const mark = marks.get(session)
  return mark === undefined ? {} : { [sessionVariable]: mark }
}

/** The owner's git may have a helper that answers with their password. A role does not use it. */
const gitWithNoPassword = {
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "credential.helper",
  GIT_CONFIG_VALUE_0: "",
  GIT_TERMINAL_PROMPT: "0"
}

/** dsh's own shell, with those things in the environment of each command, and the settings of npm that have no token. */
export class MstackShell extends SandboxBashExecutor {
  override resolve(request: ShellExecRequest): ShellExecSpec {
    const mark = marks.get(request.dshEnv?.DSH_SESSION_ID ?? "")
    return super.resolve({
      ...request,
      env: { ...request.env, ...gitWithNoPassword, ...npmForRoles(), ...(mark === undefined ? {} : { [sessionVariable]: mark }) }
    })
  }
}
