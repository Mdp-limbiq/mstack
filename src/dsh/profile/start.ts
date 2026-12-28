import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { profileName } from "./write.ts"

/** The dsh of mstack's own `node_modules`. With two copies of its packages, the errors of the tools lose their code. */
const dshProgram = (): string =>
  join(dirname(createRequire(import.meta.url).resolve("@deepseek-ai/dsh/package.json")), "lib", "bin.js")

export interface DshStart {
  readonly dshHome: string
  readonly home: string
  readonly temporary: string
  readonly path: string
}

/** What `supervise` runs, with the whole of its environment. No key travels in it: dsh asks mstack for each one. */
export const dshCommand = ({ dshHome, home, path, temporary }: DshStart) => ({
  program: process.execPath,
  args: [dshProgram(), "--profile", profileName],
  env: { PATH: path, HOME: home, TMPDIR: temporary, DSH_HOME: dshHome, DSH_TELEMETRY_DISABLED: "1" }
})
