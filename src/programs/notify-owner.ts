import { notifyOwner as notify } from "../core/owner/index.ts"
import { program } from "../core/program/contract.ts"
import { notifyOwner } from "../core/program/contracts/notify-owner.ts"
import { teamSide } from "./owner-side/layer.ts"

export default program(notifyOwner, {
  only: {
    run: (given, call) => notify(given, call),
    print: ({ id }) => `${id}: told\n`
  }
}, teamSide)
