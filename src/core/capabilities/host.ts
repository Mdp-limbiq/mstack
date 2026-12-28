import { Context } from "effect"

/** The dsh that is installed. What it said of a role is of one version, and with another one it has to be asked again. */
export class InstalledDsh extends Context.Service<InstalledDsh, { readonly version: string }>()("mstack/InstalledDsh") {}
