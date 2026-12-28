---
format: "2.0"
rev: 1
area: infrastructure
cto: infrastructure-cto
schedule: null
---
# The first step of the owner in `<environment>`

The owner does this once for each environment, in the page of `<provider>`, with his own account. The team never does it for him. Nobody asks him for a value: when he ends, he says only that it is done. Before he starts, he turns on the two factors of his account.

## What to create

- To fill: each thing, in the order in which it is made, and what it is for in one line. An identity for the release to `<environment>`, that only the production job of this repository can take, best with nothing stored. The store of the secrets of the product.

## With which name

- To fill: the exact name of each thing. The rows of `infrastructure/credentials.yaml` and the code of the infrastructure have the same one.

## What to click

- To fill: the address of each page, and each button and field in its order, with what he will see after it. A secret is typed or made in the page of the provider, and stays there.

## What to leave off

- Any key that does not end by itself, if the provider has a way without it.
- Permission for more than this environment, for the account of the owner, or to change who has permission.
- To fill: what this page has on by itself and has to be turned off.

## What to turn on so that its use is logged

- To fill: the log of the provider that says who used each thing and when, and for how long it keeps it. Its name goes in `logged_in`.
- To fill: the alerts of the provider for a use that is not usual and for the bill, to the mail of the owner.

## What to check at the end

- To fill: what he sees when it is right, in each page. The first release to `<environment>` shows that the identity works; a job of another branch shows that it is refused.
- He answers this step with "it is done". With nothing else: no name, no key and no picture of the page.
