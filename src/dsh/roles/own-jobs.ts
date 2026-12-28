import type { Context as Cordis } from "@deepseek-ai/cordis"
import type { ToolExecution, ToolExecutionResult } from "@deepseek-ai/dsh-tools"

// dsh lets any session list, read and stop a job with no owner, and the checks, the merge and the products of mstack are
// jobs like that: 05-supervisor.md. A role sees only its own ones.

/** Asked for no session, dsh gives only the ones that have no owner. */
const idsOfNobody = (dsh: Cordis): ReadonlySet<string> => new Set(dsh.jobs.list().map(({ id }) => id))

const namesOne: ReadonlySet<string> = new Set(["job_output", "job_kill"])

/** Why this call is refused, in the words of dsh for a job that is not there. */
export const denyJobOfNobody = (dsh: Cordis, { arguments: given, name }: Readonly<ToolExecution>): string | undefined => {
  const id = (given as { readonly job_id?: unknown } | undefined)?.job_id
  return namesOne.has(name) && typeof id === "string" && idsOfNobody(dsh).has(id) ? `unknown job ${id}` : undefined
}

/** What `job_list` gives without them. Undefined when there is nothing to take out. */
export const listWithoutThem = (dsh: Cordis, { name }: Readonly<ToolExecution>, { isError, value }: Readonly<ToolExecutionResult>) => {
  if (name !== "job_list" || isError === true || !Array.isArray(value)) return undefined
  const hidden = idsOfNobody(dsh)
  const own = value.filter((job) => !hidden.has((job as { readonly id: string }).id))
  return own.length === value.length ? undefined : own
}
