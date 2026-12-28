---
format: "2.0"
rev: 1
area: infrastructure
cto: infrastructure-cto
schedule: null
---
# A credential leaked

Follow it from the first part, in this order, for any credential that somebody or something else may have read. Nobody waits to be sure: a new secret costs minutes. Never copy the value anywhere, not even to say which one it was: its name in `infrastructure/credentials.yaml` is enough.

## How it is found

- The scan of mstack, over the records, the messages and the workspaces: it raises a flag with the file and the line, and never the value.
- A program of this computer that was started with the name of a credential of production in its environment: a flag that names the program and the variable.
- The scan of the host of the repository, and the alerts of each provider, that go to the owner's mail.
- To fill: which alerts are on at each provider of this project, and to whom they go.

## Revoke, at once

This comes before anything else, also before knowing who did it.

- Look for its row in `infrastructure/credentials.yaml`. `revoke` says who can do it, and how.
- `by: pipeline`: run that job now.
- `by: owner`: only he can. Tell him at once with a notice of the kind `stopped`, with the page, the button and what stops working until there is another one. **This depends on the owner being there, at any hour.** The notice says so, and until he does it the credential is open.
- Never ask him for the value, and never ask him to paste one in the chat. He says only that it is done.
- To fill: for each credential that only the owner can revoke, the page and the button.

## Another one

- The new secret is made in the store of the provider, by the way that `rotation.how` says. It never goes through a chat, a request or a file.
- The product reads it by the same name. Start again what read the old one, and look that it works.
- Write in the row the new date of `rotation`.

## Clean up

- Look for every copy of the old one: the code and its history, the records, the logs of the checks and of the pipeline, the messages.
- Take each copy out. What is in the history of the repository stays there for whoever has a clone, so the old one is revoked first and this is never instead of that.
- If it was in a file of this computer, take that file out, and say in the row where it lives now.

## Who used it

- Open the log that `logged_in` of its row names. Look at every use since the moment when it was exposed, and not since it was found.
- For each use that is not of the product: from where, when, and what it read or changed.
- If the log does not reach that far, write that nobody can know, and take the worst case as true.

## Who is told

- The owner, in plain words: what was open, since when, what somebody could have done with it, what was done already, and what he has to do. The notice is of the kind `stopped`.
- If data of other people could have been read, that is a decision of the owner, with what the law of the country asks for.
- If there is an amount to pay, for example for what somebody ran in the account of the provider, he is always asked first.
- To fill: who else has to know in this project, such as a customer with a contract that asks for it.
