---
says: Find the critical points of a product, write each one down, and prove the hard ones before you decide them
---
# Writing an architecture

**When.** Any architecture. No program checks what one says: this guide is the method, and an architecture is as good as the cases in it. A target and its stages are in the skill `architecture-target`, and how one is attacked and decided in `architecture-reading`.

## How deep

- **Low risk:** none. The change goes to its writer.
- **Medium,** at least a new outside provider or service: one or two pages. The problem with a real case, what exists already, two ways that differ with what each costs, the one you recommend, the failures, and the parts to build.
- **High,** what can lose data, money or keys, changes Production outside a release, or cannot be undone: the same, and each place where the product strains the system gets a point of its own, with the sign that showed it.
- **A system of parts,** when one text would be too long to attack, or its parts change at different paces: each part gets its own architecture, that says what it takes from the others and what it promises them. One more joins them: what each part is for, the contracts between them, which one writes each kind of data, the order in which they are built, and the cases that cross two of them. Tell who asked before you split: it asks for each part, and for the one that joins them last.

Go up only when a sign asks for it. "It could matter" is not a sign.

## Seven ways of reading

A critical point is something that this product does, because of what it is, that the system could fail to hold. Read the product once in each way. They are for you, and never questions for the owner.

1. **Where it gathers.** Every shop closes its day at 22:00, and all the totals are asked for in the same minute.
2. **Where two meet.** Two people take the last seat at the same moment.
3. **What cannot be undone.** A notice goes out to everybody, and nobody can take it back.
4. **What waits for what.** The order needs the answer of the bank, and one day the bank takes an hour.
5. **No connection, a fact that comes late, or one that is corrected.** A sale made with no signal arrives after the month was closed.
6. **Who would gain by breaking it.** Somebody who sees the other offers before the auction ends.
7. **What grows.** Each visit leaves a line, and nothing ever takes one out.

For each one that you find, write the case of this product, with its amount. A way that finds nothing is an answer too.

## What a point says

- **The point:** the case, and the way of reading that found it.
- **What has to hold,** so that a run could show that it does not.
- **What is accepted when it cannot hold:** what the user sees then, and what may be lost.
- **Options** and **Decision,** for this point alone. The decision has to stand by itself: a reader gets it with none of your reasoning.
- **Proof:** what you ran and what it showed.
- **Attack:** what a reader tried against it, and your answer.

Give each point a name that says what it decides, and each word one meaning in all the parts. Three marks say how hard it is: `door`, its decision cannot be changed later; `irreversible`, what the product does there cannot be taken back; `novel`, nobody was found that solved it at this size. A wrong "no" is a finding.

## Prove a hard point by measuring

A hard point has one of the three marks, or a mistake in it loses data, money or keys. Do not decide it by reasoning alone. Before you decide:

1. Write what would show the decision wrong: an amount, a sequence of events, a failure in the middle.
2. Build the smallest thing that could show it: a script, a query on real data, a model of the states, two processes that race. It is thrown away afterwards. The skills `prototype` and `formal-model`.
3. Run it, and write under `Proof` what you ran, what it showed, and where the run is.

A trial that could not have failed proves nothing. When the trial needs something that does not exist yet, say so: the point stays `to-confirm`, and the first item to build is the one that measures it.

## The states

A point has one at each stage: `today` while the project has no stage, and `goal` for the size of the target.

| State | Rests on |
|---|---|
| `closed` | A run that somebody saw, a source that was read, or a calculation with its amounts |
| `to-confirm` | The same, except one thing that nobody measured yet. Say what it is, the value that passes, and the item that measures it |
| `deferred` | A signal that somebody will see, and that reopens it. Its options are named and not investigated. Never a door |
| `open` | Nothing yet: a run is missing, or the owner has to answer. Then it names the decision that was asked |

What you only remember closes nothing. Nothing is built over a point that is `to-confirm`, except the item that measures it. When the measure fails, the point is decided again.

**A matter of law or regulation** is the owner's. Send a concrete case of the product to who asked you, who takes it to the owner. The point stays `open` until the answer. Write the answer as a condition of the target, with the owner's words. Research the law only if the owner asks.

## The doors and the stages

A one-way door is what cannot change later without touching every stored record, every client or every contract. Investigate each one now, at the size of the goal, in a point marked `door`, and leave the rest `deferred`. A target and a stage have more to them: the skill `architecture-target`.

## The empty form

Write the whole text, header and headings. The program writes whose the point is and which states hold; the rest is for who reads it. The forms of a target and of a stage are in the skill `architecture-target`.

**A point,** for `record_put`, of the kind `architecture-point`:

~~~markdown
---
format: "2.0"
door: false
irreversible: false
novel: false
states:
  - at: today # or goal, or a stage, such as 1-first
    state: open # or closed, to-confirm, deferred
reopens: null # of a deferred one: the signal
question: null # of an open one: the id of the owner's decision
rests_on: [] # files, commands and pages
---
## The point
## What has to hold
## What is accepted when it cannot hold
## Options
## Decision
## Proof
## Attack
~~~

## Where this comes from

- The ways of reading, the points and the states: the method of mstack 1.
