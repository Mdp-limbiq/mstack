import { loadProgram } from "../programs/index.ts"
import { mstackPlugin } from "./supervisor/plugin.ts"
import { layerProduct } from "./supervisor/product.ts"

// What dsh loads. A test that has other pieces gives them to `mstackPlugin`, and exports what it gives.

export { mstackPlugin } from "./supervisor/plugin.ts"
export type { PluginParts } from "./supervisor/plugin.ts"
// The other rows of the profile, by the names of src/dsh/profile/write.ts
export { MstackCredentials as accounts } from "./accounts/credentials.ts"
export * as search from "./accounts/search.ts"
export { MstackShell as shell } from "./roles/shell.ts"
export * as guides from "./guides/index.ts"

export const { apply, inject, name } = mstackPlugin({ layer: layerProduct, load: loadProgram })
