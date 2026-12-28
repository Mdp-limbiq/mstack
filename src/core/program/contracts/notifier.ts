import { contract, Done, form } from "../contract.ts"

export const notifier = contract({
  name: "notifier",
  runsOn: "owner",
  forms: {
    only: form({
      does: "Wakes the controller chats of this computer, and sends what was kept for a server. launchd runs it",
      input: {},
      output: Done,
      endsWhenStopped: true,
      who: ["owner", "controller", "service"],
      refusals: ["already-running"]
    })
  }
})
