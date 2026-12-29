import { program } from "../../core/program/contract.ts"
import { accountSignIn } from "../../core/program/contracts/account/sign-in.ts"
import { layerOfOwner } from "../../dsh/accounts/layer.ts"
import { signIn } from "../../dsh/accounts/sign-in.ts"

export default program(accountSignIn, {
  only: {
    run: ({ account, provider }, { caller }) => signIn(caller, provider, account),
    print: ({ account, says }) => `${account}\n${says}`
  }
}, layerOfOwner)
