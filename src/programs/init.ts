import { init as contract } from "../core/program/contracts/init.ts"
import { program } from "../core/program/index.ts"
import { initProject } from "../core/records/new-project/init.ts"
import { layerSystem } from "../platform/layer.ts"

const listed = (title: string, lines: ReadonlyArray<string>) => lines.length === 0 ? "" : `${title}\n${lines.map((line) => `  ${line}\n`).join("")}`

export default program(contract, {
  only: {
    run: ({ project }, { caller }) => initProject(project, caller),
    print: ({ missing, project, written }) => `${project}\n${listed("written", written)}${listed("missing", missing)}`
  }
}, layerSystem)
