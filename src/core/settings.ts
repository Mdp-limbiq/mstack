import { Effect, Option, Result } from "effect"
import { readFileSync } from "node:fs"
import { assetPath } from "./program/assets.ts"
import { decodeWith, parseYaml } from "./schema/codec.ts"
import type { MstackYaml } from "./schema/records/mstack-yaml.ts"
import { Settings } from "./schema/settings.ts"
import { Records } from "./services/records.ts"

/** A missing or incomplete package is an installation error. */
export const defaults = Result.getOrThrow(Result.flatMap(
  parseYaml(readFileSync(assetPath("settings.yaml"), "utf8")),
  decodeWith(Settings, "settings.yaml")
))

/** The override was checked with the rest of mstack.yaml in the base. */
export const settingsOf = ({ settings = {} }: Pick<MstackYaml, "settings">, retention_days = defaults.kept.retention_days): Settings => ({
  duties: { ...defaults.duties, ...settings.duties },
  accounts: { ...defaults.accounts, ...settings.accounts },
  admission: { ...defaults.admission, ...settings.admission },
  hours: { ...defaults.hours, ...settings.hours },
  kept: { ...defaults.kept, retention_days, ...settings.kept }
})

/** One snapshot per project service, shared by all turns and supervisor fibers. */
export const settings = Effect.flatMap(Effect.serviceOption(Records), (records) =>
  Option.isSome(records) ? records.value.settings : Effect.succeed(defaults))
