import { Effect, Layer } from "effect"
import { nowTime, refuse } from "../../core/owner/check-text.ts"
import { program } from "../../core/program/contract.ts"
import { accountModel } from "../../core/program/contracts/account/model.ts"
import { Place } from "../../core/program/place.ts"
import { layerRecords } from "../../core/records/index.ts"
import { readOpened } from "../../core/records/machine-files.ts"
import { accountOf, providerOf } from "../../core/records/opened.ts"
import { beforePut, refuseProject } from "../../core/records/put.ts"
import { modelsOfRow } from "../../core/records/roles-table.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { Slug } from "../../core/schema/ids.ts"
import type { Line, TeamRole } from "../../core/schema/ids.ts"
import { roleRow } from "../../core/schema/records/project.ts"
import { Records } from "../../core/services/records.ts"
import { onlyTheOwner } from "../../dsh/accounts/add.ts"
import { modelsOf } from "../../dsh/accounts/pi.ts"
import { layerSystem } from "../../platform/layer.ts"

export default program(accountModel, {
  only: {
    run: ({ role, model, effort, pool, words }, { caller }) => Effect.gen(function*() {
      const records = yield* Records
      if (role === undefined) return (yield* records.get("project")).value.header.roles
      yield* onlyTheOwner(caller, words)
      yield* beforePut("project", "")
      const { value: before } = yield* records.get("project")
      const { roles, rev } = before.header
      const [name, line] = role.split("/") as [TeamRole, Line?]
      const row = { ...roleRow(before.header, name, line), model: model!, effort: effort!, pool: pool! }
      const value = { ...before, header: { ...before.header, roles: { ...roles, [role]: row } } }
      const checked = yield* Effect.scoped(refuseProject(before, value))
      if (!checked && roles[role]) return roles
      // A new line can match the role exactly, so refuseProject saw no change.
      const { opened, name: project } = checked ?? { opened: yield* readOpened, name: (yield* (yield* Place).project).name }
      const account = accountOf(opened, project, row.pool)
      const provider = account && (yield* Effect.fromResult(providerOf(opened, account.provider)))
      const served = provider ? yield* modelsOf(provider) : []
      const missing = modelsOfRow(row).find((choice) => !served.some(({ id }) => id === choice))
      if (missing !== undefined) {
        return yield* refuse("outside-table", `${pool} does not serve ${missing}`, "Choose a pool in `mstack account list` that serves every model in the row")
      }
      const why = words?.trim() || "The owner changed it at their terminal"
      yield* records.write({
        by: "owner", message: `Set the model of ${role}`,
        records: [{ kind: "project", id: "", rev, value }],
        log: [{ at: yield* nowTime, actor: Slug.make("owner"), subject: `roles/${role}`, decision: `${model} ${effort} ${pool}`, why, evidence: "mstack account model" }]
      })
      return value.header.roles
    }),
    print: printYaml
  }
}, layerRecords.pipe(Layer.provideMerge(layerSystem)))
