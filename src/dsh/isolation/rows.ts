import { join } from "node:path"

/**
 * The rows that a profile of dsh adds to its `cordis.patch.yml`, after the ones of `@deepseek-ai/dsh-base`. They take out
 * the sandbox, the files and the programs of dsh and put the ones of this folder in their place, with the guard of the
 * searches.
 *
 * `folder` is where the four files are, whole path, and `extension` how they end: `.ts` here, and `.mjs` in `dist`,
 * where each has to be an entry of the build. They are four files and not a part of the plugin of mstack, so that each
 * one is there before any plugin that needs `ctx.sandbox`, `ctx.fs` or `ctx.subprocess`.
 *
 * Two more things have to be true in the profile:
 * - `permission` has only modes with a sandbox. dsh asks for no sandbox in `danger-full-access`.
 * - Each `apiKeyEnv` is given, and the key is in the store of credentials and never in the environment of dsh.
 */
export const isolationRows = (folder: string, extension: ".ts" | ".mjs" = ".mjs") => [
  { id: "sandbox", disabled: true },
  { id: "fs-sandbox", disabled: true },
  { id: "subprocess", disabled: true },
  {
    insert: ["sandbox", "files", "programs", "search"].map((name) => ({
      id: `mstack-${name}`,
      name: join(folder, `${name}${extension}`)
    }))
  }
]
