import { Effect } from "effect"
import { execFile } from "node:child_process"
import { cp, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

const repo = join(import.meta.dirname, "../..")
const start = "src/dsh/profile/start.ts"
const whole = `DSH_TELEMETRY_DISABLED: "1" }`

/**
 * `mstack` as it is installed, with one line changed: the environment of dsh, that mstack writes whole, has also what is
 * given here. It is how a test brings its made-up servers to a dsh that `mstack supervise` started by itself.
 */
export const buildWith = (folder: string, env: Readonly<Record<string, string>>) =>
  Effect.promise(async () => {
    await mkdir(folder, { recursive: true })
    const root = await realpath(folder)
    for (const name of ["build.mjs", "package.json", "providers.yaml", "settings.yaml", "guidance", "src"]) await cp(join(repo, name), join(root, name), { recursive: true })
    await symlink(await realpath(join(repo, "node_modules")), join(root, "node_modules"))
    const text = await readFile(join(root, start), "utf8")
    if (text.split(whole).length !== 2) throw new Error(`${start} does not have \`${whole}\` once`)
    await writeFile(join(root, start), text.replace(whole, `DSH_TELEMETRY_DISABLED: "1", ...${JSON.stringify(env)} }`))
    await promisify(execFile)(process.execPath, ["build.mjs"], { cwd: root })
    return join(root, "dist/mstack.mjs")
  })
