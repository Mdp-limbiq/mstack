import { Schema } from "effect"
import { Format, Text } from "../ids.ts"

/**
 * `~/.mstack/closed.yaml`: the token files of the providers' programs that the projects of this computer use, each one as
 * `~/<path>`. mstack writes it from their inventories of credentials and only adds. `src/dsh/isolation/denied.ts` closes them.
 */
export const Closed = Schema.Struct({ format: Format, files: Schema.Array(Text) })
export type Closed = typeof Closed.Type
