import { Schema } from "effect"
import { contract, form } from "../contract.ts"
import { input, option } from "../fields.ts"
import { Text } from "./shared.ts"

export const setup = contract({
  name: "setup",
  runsOn: "both",
  // `--upgrade` copies the stores as the release of before left them
  keepsCalls: false,
  forms: {
    only: form({
      does: "Says what is there and what is missing, on this computer and for the project. By itself it changes nothing",
      input: {
        install: option.flag("Writes the service and the hooks of the owner's chat, after it shows them"),
        upgrade: option.flag("Installs this release in all the projects of the computer, and goes back if one does not start"),
        host_key: option.text(Text, "With --install: the fingerprint of the host of the remote, after the owner compared it with the one that the page of the host publishes", { value: "<SHA256:…>" }),
        remove: option.flag("Takes out exactly what --install wrote"),
        words: input.optionalProse("For --install, --upgrade and --remove, from the chat of the project: exactly what the owner wrote")
      },
      output: Schema.Struct({
        what: Text,
        state: Schema.Literals(["there", "missing", "written", "removed", "note"]),
        needed: Schema.Boolean,
        says: Text,
        fix: Schema.optionalKey(Text)
      }),
      many: true,
      who: ["owner", "controller", "chat", "service"],
      writes: true,
      refusals: ["sandbox-does-not-hold", "network-folder", "other-node"],
      readsInput: (given) => given.install === true || given.upgrade === true || given.remove === true,
      together: (given) =>
        [given.install, given.upgrade, given.remove].filter((one) => one === true).length > 1
          ? "give only one of --install, --upgrade and --remove"
          : given.host_key !== undefined && given.install !== true
          ? "--host-key goes with --install"
          : undefined
    })
  }
})
