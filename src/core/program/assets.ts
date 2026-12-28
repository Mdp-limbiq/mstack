import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * A file or folder that is part of mstack and is not code: `guidance`, `providers.yaml`, `settings.yaml`. In the package it is
 * beside the programs, in `dist/`, and in the repository at its root.
 */
export const assetPath = (name: string, from: string = dirname(fileURLToPath(import.meta.url))): string => {
  const here = join(from, name)
  if (existsSync(here)) return here
  const above = dirname(from)
  if (above === from) throw new Error(`mstack has no ${name}: its installation is damaged`)
  return assetPath(name, above)
}
