import { join } from "node:path"

/** What this computer keeps of a project of a server: `~/.mstack/remote/<project>`. */
export const remoteFolder = (mstackHome: string, project: string): string => join(mstackHome, "remote", project)
