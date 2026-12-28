import { accessSync, constants } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"

// The browser is one that the computer has already: mstack downloads none, and starts it with a profile of its own.

const inApplications = [
  "Google Chrome.app/Contents/MacOS/Google Chrome",
  "Chromium.app/Contents/MacOS/Chromium",
  "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "Brave Browser.app/Contents/MacOS/Brave Browser"
]
const inPath = ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "microsoft-edge-stable", "brave-browser"]

const isThere = (path: string) => {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

const places = (): ReadonlyArray<string> => [
  ...(process.platform === "darwin" ? ["/Applications", join(homedir(), "Applications")].flatMap((folder) => inApplications.map((one) => join(folder, one))) : []),
  ...(process.env["PATH"] ?? "").split(delimiter).filter((folder) => folder !== "").flatMap((folder) => inPath.map((name) => join(folder, name)))
]

/** `named`: the one that the project says, in the place of whichever there is. */
export const findBrowser = (named?: string): string => {
  if (named !== undefined) {
    if (isThere(named)) return named
    throw new Error(`there is no browser in ${named}`)
  }
  const found = places().find(isThere)
  if (found !== undefined) return found
  throw new Error("this computer has no browser of the family of Chromium: Chrome, Chromium, Edge or Brave")
}
