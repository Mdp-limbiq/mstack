import { runAsProcess } from "../shell.ts"
import calls from "./calls.ts"
import remote from "./remote.ts"
import sample from "./sample.ts"

const { SAMPLE_CALLS, SAMPLE_SERVER } = process.env
runAsProcess(sample, {
  args: process.argv.slice(2),
  ...(SAMPLE_CALLS === undefined ? {} : { calls: async () => calls }),
  ...(SAMPLE_SERVER === undefined ? {} : { remote: async () => remote })
})
