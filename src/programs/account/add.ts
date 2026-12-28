import { program } from "../../core/program/contract.ts"
import { accountAdd } from "../../core/program/contracts/account/add.ts"
import { addAccount } from "../../dsh/accounts/add.ts"
import { layerOfOwner } from "../../dsh/accounts/layer.ts"

export default program(accountAdd, {
  only: {
    run: ({ monthly_usd, pool, projects, provider, words }, { caller }) => addAccount(caller, { monthly_usd, pool, projects, provider, words }),
    print: ({ account, pool, projects, provider }) =>
      `${account} of ${provider} is open, ${pool === null ? "and no pool uses it yet" : `in the pool ${pool} for ${projects.join(", ")}`}\nTry it with \`mstack account check ${account}\``
  }
}, layerOfOwner)
