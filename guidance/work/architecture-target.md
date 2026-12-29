---
says: Work out the target of a product, its one-way doors and its stages, each with the measure that ends it
---
# The target and its stages

**When.** You write the target of a project or one of its stages, or you read one.

## The doors

A one-way door is what cannot change later without touching every stored record, every client or every contract. That sentence is the whole test.

Investigate each door now, at the size of the goal, in a point marked `door`. Leave the rest `deferred`. Often a seam keeps something from being a door: a place where the part can be taken out without touching the others.

## The stages, by calculation

The owner says where it ends, and what the product does that is new: those stages are of `behaviour`. You find the ones of `amount`:

1. Write today's use and the goal, each with its source. If nobody stated one, say that. Never fill it in.
2. For each part, find what one more user costs it, and the most that it holds. Measure it, or read it for the version in use.
3. Divide. That is the amount where the part stops holding.
4. The first part to run out ends the stage. Do it again with what takes its place, until the goal holds.

One server answers 200 requests a second, measured. A shop makes 2 in its busiest minute. The stage ends at 100 shops. Ten more come each month and the move takes one, so the trigger is near at 80.

There may be few stages, or one. Detail the current one and the next move, and give a line to the rest. Say what is thrown away later on purpose, at which stage, and the seam that makes it cheap: never what holds data or a contract. A trigger is a measure, its unit, where it is read, and two values: `near`, early enough to build the move, and `full`. The program reads the measures at the hour that the target says, and tells the infrastructure CTO when one is near.

Decide too which checks go in the quick suite, that every writer waits for, and which only in the full one. The guide `checks` says how to choose.

## Empty forms

Write the whole text, header and headings. The program reads the goal, the hour, the conditions and the stages of a target, and the triggers and the cost of a stage. The rest is for who reads it.

**A target,** for `target` of `architecture_submit`:

~~~markdown
---
format: "2.0"
rev: 0 # of the target.md that you read, or 0
goal: ""
goal_source: product.md # or the id of the decision or the request where the owner said it
read_at: { cron: "0 9 * * *", time_zone: UTC } # when its measures are read
conditions: [] # the ones that it has now, as they are
stages:
  - { n: 1, slug: "…", because: behaviour, line: "" } # or amount
---
## The goal
## What it needs at the goal
## The doors
## The way there
~~~

**A stage,** for `stage`:

~~~markdown
---
format: "2.0"
n: 1
triggers:
  - { id: "…", measure: "", unit: "", when: over, near: null, full: null, lead: "" } # or under. lead: why near leaves time for the move
cost:
  - { provider: "", monthly: 0, currency: USD, source: "" }
---
## What runs
## What it serves
## What is replaced later
## Security
## The next transition
~~~

Under `What it serves`: the real use of today, and where that is known from. Under `Security`: where the secrets live, which identities exist, who reaches Production, how access is taken away, and who keeps the keys of the backups. Each cost has the page where the price was read.

## Where this comes from

- The seam: Martin Fowler, on replacing a system part by part.
- How far an architecture reaches: Jeff Dean, in slides shown at Stanford. One that holds to 10 or 20 times its size is often not the right one for 100 times. It never says how many stages there are.
