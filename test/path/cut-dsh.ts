import { join } from "node:path"

/** Where `plugin/cut.ts` cuts, or makes fail, what dsh does with a message that it was given. */
export type CutOfDsh =
  | "dies before it is saved"
  | "dies before the step"
  | "dies in the step"
  | "fails before the step"
  | "fails in the step"

/** Its file in the folder of the project says that it has to happen, once. */
export const cutFile = (where: CutOfDsh) => join(".mstack", "state", `cut ${where}`)
