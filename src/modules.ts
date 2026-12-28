import { existsSync, readdirSync } from "node:fs"

/**
 * A module of `src` that may not be there yet, by its path without `.ts`: `programs/check`, `owner-text/es/inbox`.
 * Undefined when there is no such file, so a piece that is not built stops only who asks for it.
 *
 * `build.mjs` puts another version of this file in the bundle, with one lazy `import` for each file that it found.
 */
export const importModule = (path: string): Promise<{ readonly default: unknown }> | undefined => {
  const file = new URL(`./${path}.ts`, import.meta.url)
  return existsSync(file) ? import(/* @vite-ignore */ file.href) : undefined
}

/**
 * All the modules of a folder that are there, by their name, so that a piece adds a file and changes no list. The folders
 * are the ones of `folders` in `build.mjs`. `names`: the only ones that count, when other files are beside them.
 */
export const modulesIn = async (
  folder: string,
  names?: ReadonlyArray<string>
): Promise<Readonly<Record<string, { readonly default: unknown }>>> => {
  const at = new URL(`./${folder}/`, import.meta.url)
  const found = existsSync(at) ? readdirSync(at).filter((file) => isModule.test(file)).map((file) => file.slice(0, -3)).sort() : []
  const wanted = found.filter((name) => names?.includes(name) ?? true)
  return Object.fromEntries(await Promise.all(wanted.map(async (name) => [name, await importModule(`${folder}/${name}`)!] as const)))
}
const isModule = /^(?!index\.ts$)[a-z0-9-]+\.ts$/
