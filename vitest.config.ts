import { availableParallelism, loadavg } from "node:os"
import { defineConfig } from "vitest/config"
import { mostRuns } from "./src/core/admission/rules.ts"

// The `engines` of package.json. With 26.8.1 the copy of the store never ends, and only that test says so, by its time.
const [major, minor, patch] = process.versions.node.split(".").map(Number) as [number, number, number]
const from = (least: readonly [number, number]) => minor > least[0] || (minor === least[0] && patch >= least[1])
if (!(major > 26 || (major === 26 && from([13, 1])) || (major === 24 && from([22, 3])))) {
  throw new Error(`mstack needs Node ^24.22.3 || >=26.13.1, and this is ${process.versions.node}`)
}

const cores = availableParallelism()
const share = Math.floor(cores / mostRuns({ cores }))

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    globalSetup: ["test/support/templates.ts"],
    // Those need real tools or accounts, and run by hand.
    exclude: ["test/live/**", "node_modules/**", "build/**", "dist/**"],
    // They start real programs, and other work may be running on the computer. A test waits for an event, so this is
    // only the point where it is certain that the event will not come.
    // Leave a share for every check that admission can start, even if it starts after this one.
    maxWorkers: Math.min(share, Math.max(2, Math.min(Math.ceil(cores / 3), Math.floor(cores - loadavg()[0]!)))),
    testTimeout: 30_000,
    hookTimeout: 30_000,
    env: {
      // No test uses the settings, the sign-ins or the session of whoever runs it.
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      MSTACK_SESSION: ""
    }
  }
})
