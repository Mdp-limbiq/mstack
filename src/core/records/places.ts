import { join } from "node:path"

// Where the records of a project are, from its folder.

/** An orphan branch: a record never moves the base. */
export const recordsBranch = "mstack/records"
export const recordsRef = `refs/heads/${recordsBranch}`
/** What makes it in a clone. A fetch brings only the one of the remote, and no program reads that one. */
export const takeFromRemote = `git branch ${recordsBranch} origin/${recordsBranch}`

/** The branch checked out, for a person to read. No program reads it. */
export const recordsFolder = (project: string) => join(project, ".mstack", "records")
export const stateFolder = (project: string) => join(project, ".mstack", "state")
/** Of who writes in the branch. The system frees it when its process dies. */
export const writeLock = (project: string) => join(stateFolder(project), "records.lock")
export const pushLog = (project: string) => join(project, ".mstack", "logs", "push-records.log")

export const authorOf = (by: string) => ({ name: by, email: "records@mstack.invalid" })
