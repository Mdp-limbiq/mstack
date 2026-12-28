import { Effect } from "effect"
import { dirname, join } from "node:path"
import type { Place } from "../program/place.ts"
import { findSecrets } from "../schema/secrets.ts"
import type { Files } from "../services/platform.ts"

// `~/.npmrc` is closed to the roles, because npm keeps its tokens there. What they get in its place is a copy with the
// registries and the settings, and with nothing that signs in.

/** Where npm looks for the settings of the user, and for the ones that are under them. */
export const userConfig = "NPM_CONFIG_USERCONFIG"
export const globalConfig = "NPM_CONFIG_GLOBALCONFIG"

/** Of `mstackHome`. */
export const npmrcOfRoles = "npmrc"

const signsIn = /(^|[_-])auth(?!or)|token|passw|secret|username|^(otp|email|key|cert|keyfile|certfile)$/i
const withPassword = /:\/\/[^/\s@]+@/

/** Each line that is a setting and is not known to sign in. `//<registry>/:<what>` is only for that, so all of them go. */
export const withoutTokens = (text: string): string =>
  text.split(/\r?\n/).filter((line) => {
    const [name = "", ...value] = line.split("=")
    const key = name.trim().replace(/^["']|["']$|\[\]$/g, "")
    if (key === "" || /^[#;[]/.test(key) || key.startsWith("//")) return false
    return !signsIn.test(key) && !withPassword.test(value.join("=")) && findSecrets(line).length === 0
  }).map((line) => `${line}\n`).join("")

/** Makes the copy again if the one of the user is another now, and gives its path. Without one it is empty, and it is there all the same. */
export const copyNpmrc = Effect.fnUntraced(function*(files: Files["Service"], { mstackHome }: Pick<Place["Service"], "mstackHome">) {
  const copy = join(mstackHome, npmrcOfRoles)
  const own = withoutTokens((yield* files.readIfThere(join(dirname(mstackHome), ".npmrc"))) ?? "")
  if ((yield* files.readIfThere(copy)) !== own) yield* files.write(copy, own, 0o644)
  return copy
})
