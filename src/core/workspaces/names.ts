import { join } from "node:path"
import { parseAddress } from "../schema/address.ts"
import type { Address } from "../schema/address.ts"
import type { ChangeName } from "../schema/ids.ts"

// Where each folder is. A change has only letters, digits and hyphens, so none of these is ever the one of another.

export const workspacesIn = (project: string) => join(project, ".mstack", "workspaces")

/** One that is not finished. `repair` takes it away. */
export const makingPrefix = ".making-"

const ofReview = ".review"
/** The two clones of a reviewer, that are thrown away. */
export const isOfReview = (name: string) => name.endsWith(ofReview)

const ofArchitecture = "_reviewer-architecture-"
/** The folder of who reads an architecture, in any of its modes. */
export const isOfArchitectureReader = (name: string) => name.startsWith(ofArchitecture)

export const nameOf = (address: Address): string => {
  const parts = parseAddress(address)
  switch (parts.role) {
    case "writer":
      return parts.change
    case "reviewer":
      return `${parts.change}${ofReview}`
    case "architecture-reviewer": {
      if (parts.reading !== undefined) return `${ofArchitecture}_${parts.reading}`
      const { architecture, point, mode } = parts
      // With a sign that no name has: the point `b` of `2026-12-24-a` is not who reads all of `2026-12-24-a-b`
      return `${ofArchitecture}${architecture}${mode === "fresh" ? "" : `_${point ?? mode}`}`
    }
    default:
      return `_${address.replaceAll("/", "-")}`
  }
}

export const branchOf = (change: ChangeName) => `change/${change}`
/** What a change handed over, in the project. */
export const changeRef = (change: string) => `refs/mstack/changes/${change}`
export const saveRef = (name: string, under: "saves" | "abandoned") => `refs/mstack/${under}/${name}`
/** What a role had in its own folder before it wrote a change there. */
export const beforeName = (name: string, change: ChangeName) => `${name}.before-${change}`
