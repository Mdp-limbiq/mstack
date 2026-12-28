import { program } from "../../core/program/contract.ts"
import { accountCheck } from "../../core/program/contracts/account/check.ts"
import { checkAccount } from "../../dsh/accounts/check.ts"
import { layerOfAccounts } from "../../dsh/accounts/layer.ts"

export default program(accountCheck, {
  only: {
    run: ({ account }) => checkAccount(account),
    print: ({ account, says, state }) => `${account} is ${state}: ${says}`
  }
}, layerOfAccounts)
