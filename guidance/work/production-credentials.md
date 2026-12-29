---
says: Keep the credentials of production out of reach of every role, with their dates, their log and what to do when one leaks
---
# The credentials of production

**When.** You write the inventory, a step for the owner, a stage or a change of the pipeline; you read one of those; or a credential leaked.

## The ten rules

They hold in every project from its first day.

1. **No role can read a production credential.** If you find one, that is a leak.
2. **Production changes only through a release** that runs outside the computer of the roles, after the owner's yes. A merge never releases.
3. **The files of the pipeline and the code of the infrastructure are dangerous.** They are in `danger_infrastructure`, need a decided architecture, and are read whole. A credential reaches only the production job from the reviewed base, and never the checks of a change.
4. **Test and production are separate.** A test key that opens production is a role that has production.
5. **The owner's personal and root accounts never release.**
6. **No secret goes through the chat,** a message, a request or a file. It is typed or made in the page of the provider.
7. **Each credential has a date to be changed, or expires by itself.** The owner gives the date. With none, write `rotation: { due: null }` and ask for it: never make one up.
8. **Each credential has a log** of who used it and when, and the inventory names it.
9. **The leak procedure is written** in `runbooks/leak.md`, and its drill is done with a made-up key before the first production credential exists.
10. A release that deletes data or changes identities or permissions is shown to him apart.

**The first release of a project goes to an environment of test,** with the real workflow, and with no production key made yet. When it went out, and a second one with the same approval was refused, the project may have its production identity.

## The ten kinds

The inventory is `infrastructure/credentials.yaml`. It has names and never values. `what` is one of these:

- `model-access`: what mstack itself signs in with. It never reaches the product.
- `owner-account`: his personal and root accounts. Only he uses them. No date and no log is asked of them.
- `git-host`: what mstack pushes with. It must not be able to change the rules of branches, environments or secrets.
- `deploy-identity`: one for each environment, that only the production job takes. Best with nothing stored, so that it expires with each job.
- `measure-identity`: of the job that writes what happens in production, as `runbooks/evidence.md` says. At the provider it only reads.
- `runtime-secret`: what the product reads when it starts, by name, from the provider's store. Each piece reads only its own.
- `backup-key`: apart from what it protects, so that both do not fail together.
- `publish-token`: for a package, a store of applications or a signature. In the store of the pipeline, and only for the release job.
- `state-key`: what opens the state of the infrastructure, that OpenTofu keeps encrypted. Best the key service of the provider, reached with the deploy identity, so that nothing is stored. If not, a secret of the release environment.
- `test-key`: in the one declared file, `test_keys`. It is the only kind that a role reads.

## When one leaks

Follow `runbooks/leak.md`, in this order. Nobody waits to be sure.

1. **Revoke.** `revoke` of its row says who and how. What the pipeline can revoke, it revokes now. What only the owner can goes to him at once, with the page, the button and what stops working.
2. **Make another one** in the store of the provider, by the way that `rotation` says, and look that the product works with it. Its row gets the new date.
3. **Take out each copy:** the code and its history, the records, the logs, the messages. This is never instead of the first step.
4. **Read the log** since the moment when it was exposed. If it does not reach that far, take the worst case as true.
5. **Tell the owner** what was open, since when, what could be done with it, and what he has to do. Money and the data of other people are his decisions.

Never copy the value, not even to say which one it was. Its name is enough.

## What to ask of a change of the pipeline

- Can a check of a change, or a branch that nobody reviewed, reach a credential of production?
- Does the production job run only from the reviewed base, and only after the owner's yes?
- What can its identity do that this release does not need? Can it change who has permission?
- Does anything print a secret, or leave it in a log, a cache or a file of the build?
- Which code of others runs in the job that has the credential, and is its version fixed?
- When it stops halfway or runs twice, what is left in production, and which runbook takes it back?
- Does it delete data, or change identities or permissions? Then it is shown to the owner apart.

## The step for the owner

Write it from the template that is in `runbooks/bootstrap.md`, one time for each environment: what to create and with which name, what to click, what to leave off, what to turn on so that its use is logged, and what to check at the end. It goes to him as a decision of the kind `step`. He answers only that it is done. Never ask him for a value.
