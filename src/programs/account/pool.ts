import { Effect } from "effect"
import { changeAccounts, readProjects, withProjects } from "../../core/accounts/index.ts"
import { program } from "../../core/program/contract.ts"
import { accountPool } from "../../core/program/contracts/account/pool.ts"
import { onlyTheOwner } from "../../dsh/accounts/add.ts"
import { layerSystem } from "../../platform/layer.ts"

export default program(accountPool, {
  only: {
    run: ({ name, projects, words }, { caller }) =>
      Effect.andThen(
        onlyTheOwner(caller, words),
        changeAccounts((opened) =>
          Effect.gen(function*() {
            const its = yield* readProjects(opened, projects)
            return [yield* withProjects(opened, name, its), { pool: name, projects: its === "all" ? ["all"] : its }] as const
          }))
      ),
    print: ({ pool, projects }) => `The pool ${pool} is open for ${projects.join(", ")}`
  }
}, layerSystem)
