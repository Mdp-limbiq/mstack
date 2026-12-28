import { evidenceBranch } from "../core/infrastructure/evidence.ts"
import { readInfrastructure } from "../core/infrastructure/read.ts"
import { program } from "../core/program/contract.ts"
import { infrastructure } from "../core/program/contracts/infrastructure.ts"
import { layerOf } from "../core/stages/work/layer.ts"
import { layerSystem } from "../platform/layer.ts"

const rows = (count: number) => `${count} ${count === 1 ? "thing" : "things"}`

export default program(infrastructure, {
  read: {
    run: ({ only }, call) => readInfrastructure(call, only),
    print: ({ added, branch, left_out, missing, told, triggers }) =>
      [
        branch === null
          ? `The project has no branch \`${evidenceBranch}\`, so nothing came from production.`
          : `${rows(added)} came from production to the records${left_out === 0 ? "" : `, and ${left_out} ${left_out === 1 ? "line that did not fit was" : "lines that did not fit were"} left out, with a flag`}.`,
        ...triggers.map(({ at, reached, trigger, value }) => `${trigger}: ${reached}${value === null ? "" : `, ${value} at ${at}`}`),
        ...(told.length === 0 ? [] : [`Somebody was told of ${told.join(", ")}.`]),
        ...(missing.length === 0 ? [] : [`Nobody measures ${missing.join(", ")}. There is a flag.`])
      ].join("\n")
  }
}, layerOf(layerSystem))
