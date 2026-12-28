---
says: Walk the 18 parts of a system and the 10 questions of infrastructure, so that nothing is left out in silence
---
# Walking the inventory

**When.** You write or read an architecture of Medium or High risk, or a stage closes. It is a list to think with, so that nothing is left out in silence. No program asks for it.

1. **Start with the first two questions of infrastructure.** They size the rest.
2. **Take the size from what you write.** A change: what it touches. A stage: today's real use. A target: the goal that the owner stated, or "nobody stated it".
3. **Walk the 28, and write only the ones that matter here.** For each of those say one of four: what you decided, with its reason or its point; why it is not needed, in one line; that it waits, with the signal that reopens it; or that it is the owner's, with the question. One that plainly does not apply needs no line.
4. **Build the fewest parts.** Add one when an amount asks for it.

The questions are yours. Only what is the owner's goes to the owner, with a concrete case.

**An answer is** a number with its unit and where it comes from, a run that somebody saw, or a source with its quote. A run that cannot exist yet says so, and is the first thing that the build does. A guess has its label.

**When you read the architecture of another,** each part that it calls not needed, each one that waits, and each one that it does not name is a claim. Ask what happens in this product if it is wrong.

**When a stage closes,** walk them again at the size of the one that starts.

## The 18 parts

### `system-shape`
- What has to go on when the rest stops? Only that needs a boundary.
- Which part grows or is released at another pace, by what amount? With none, keep one program and its seam.
- Which one part writes each kind of data? Two writers mean a wrong boundary.

### `language-runtime`
- What can the language and runtime of the project not do here? If nothing, they stay.
- What does each new dependency save, who maintains it, and under which licence?
- Until when does each version get patches, and who moves it to the next?

### `code-structure`
- Which rule or format will change most, and which one module knows it?
- What must never depend on what, and which check fails if it does?

### `interfaces-clients`
- On which worst device and connection does it have to work?
- What works with no connection, and which version holds when it returns?
- How long do users keep an old client? Accept it until then.
- What is seen while it waits, when it fails, and after pressing twice?
- Which languages and aids, such as a screen reader, does it need? Later they touch every screen.

### `devices-hardware`
- What does it read or move, and what confirms that an order was carried out?
- What does the device do alone when connection, power or program fails? What can hurt somebody is decided there.
- How late can an order arrive before it does harm?
- How is one updated, recovered from a bad update, and shut out when stolen?

### `realtime-multimedia`
- What has a deadline, in milliseconds, and what is lost when it is late?
- When two people see different things, which one holds?
- When it cannot keep up, what is given up first: quality, frequency or order?
- How much does one minute weigh, stored and sent?

### `apis-contracts`
- Which callers cannot change in the same release? With none, it can change freely.
- What can be sent twice, and what shows that the second is the same?
- How is a field added or retired without breaking the oldest caller, and which check notices?
- How much can one caller ask for, and what does it get after that?

### `networking`
- Who speaks first? If not the client, something keeps a connection open or wakes it.
- How many trips does the slowest screen make, and how long is each from where the users are?
- Who owns each domain and certificate, and what renews it before it expires?

### `data-storage`
- What is read most, and which writes have to hold together? That chooses the store and the shape.
- What identifies a record for ever, and by what would the data be split? Changing it touches every record.
- Which copy is the true one, how old can the others be, and which survives a mistaken deletion?
- What is personal, how long is it kept, and how is it deleted, also from the copies?
- At what amount does it stop fitting, and when is that?

### `data-processing`
- What can wait until after the user has an answer?
- What makes it safe to repeat a piece of work that stopped halfway?
- What has to go in order: all of it, or only within one customer?
- When more comes in than goes out, what waits, and what is refused?
- Where does work that always fails go, and who sees it?
- When a fact comes late or is corrected, what is computed again?

### `distributed-scaling`
- Which measured amount does not fit in one copy? With none, run one.
- When two change the same thing at once, which holds, and what does the other see?
- What does not get faster with more copies, and which run of load showed it?
- What keeps one user from taking everybody's share?

### `artificial-intelligence`
- What does the model decide that a rule could not? If a rule can, use it.
- What does a wrong answer cost, and who sees it before it acts? That limits what the model does alone.
- Which real cases judge it, and which result lets another version in?
- What could a stranger's text make it do with its tools?
- What does one use cost, which data leaves, and what works without it?

### `resilience`
- When each thing that it needs is slow or gone, does it stop, do less, or show old data?
- What fails together, because it shares a place, a key or a change?
- How long can it fail its users each month? That says what to run twice.
- After a failure, who finishes what was left, and what if everybody returns at once?
- If the whole place is lost, who starts it elsewhere, with which steps?

### `security-privacy`
- Who gains by breaking it, and what would they take?
- Where is it checked that this person can touch this record? The screen does not count.
- Which personal data can it do without? Then do not keep it.
- Where does each credential live, and which log has its use?
- When is each credential, domain and certificate renewed, and what notices when not?
- Who hears of a fault in a dependency, and how soon is it corrected?
- After a leak or an abuse, what is revoked first, and what shows how far it went?

### `testing`
- Which mistake would cost the most, and which test finds it?
- What can only be tried with the real provider or device, and where, outside production?
- Which load is run before the next stage, and what has to hold under it?

### `build-delivery`
- Is what was tried the same thing that is released?
- Which fault would only show in production, because the environments differ?
- Which servers, permissions and settings are not in `infra/`, with OpenTofu, and why?
- Who gets a release first, and which measure stops it before the rest?
- How long does an urgent patch take to reach users?

### `observability-operations`
- What will somebody ask at the first failure, and which record answers it?
- Who gets each alert, and what do they do? With nothing to do, there is no alert.
- What must never be in a log, and how long is it kept?
- What is done by hand, and where are its steps?
- What notices when what runs is not what is written?
- After an incident, who writes what changes, and where?

### `migration-retirement`
- What does this replace, and who uses it today?
- While both run, which is true, and what compares them?
- How many of today's records break the new rules?
- Up to which step can it go back, and what is lost?
- Which signal says that nobody uses the old one, and who takes it out?
- When a part ends, what happens to its personal data?

## The 10 questions of infrastructure

- **`busiest-minute`** How much comes in the busiest minute, not on the average day, at the size of the stage and at the goal?
  Answer: the arithmetic, the burst when many come at once, and which resource runs out first, at what amount.
  From: [launch checklist](https://sre.google/sre-book/reliable-product-launches/), [a skill](https://github.com/wondelai/skills), [a method](https://github.com/bmad-code-org/BMAD-METHOD).
- **`provider-limits`** Which quota, rate or limit of a plan will it meet?
  Answer: each limit with its number, quoted from the provider's page.
  From: [reliability pillar](https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/welcome.html).
- **`data-lost`** For each kind of data, how much can be lost, and how long until it is back?
  Answer: both, where the copy is, and a restore that was run. Until one ran, the copy is a guess.
  From: [a loss](https://about.gitlab.com/blog/postmortem-of-database-outage-of-january-31/), [a method](https://github.com/bmad-code-org/BMAD-METHOD).
- **`each-door`** Where does somebody or something from outside reach the service?
  Answer: each door, who can use it, how the service knows, and what a stranger can do there, also many times.
  From: [Threat Modeling Manifesto](https://www.threatmodelingmanifesto.org/), [STRIDE](https://learn.microsoft.com/en-us/azure/security/develop/threat-modeling-tool-threats) at each boundary.
- **`outgoing-calls`** How long does each call that leaves wait, and how often does it try again?
  Answer: for each, when X does not answer, the service does Y and the user sees Z.
  From: [cascading failures](https://sre.google/sre-book/addressing-cascading-failures/).
- **`ship-undo`** How does a change reach users, and how is it taken back?
  Answer: the steps of both, what the undo does not bring back, and whether it ran once.
  From: [launch checklist](https://sre.google/sre-book/reliable-product-launches/), [a method](https://github.com/bmad-code-org/BMAD-METHOD).
- **`knowing-it-works`** How does somebody learn that the service fails its users?
  Answer: one or two measures of what a user gets, where each is read, who is told and what they do first.
  From: [service level objectives](https://sre.google/sre-book/service-level-objectives/).
- **`state-restart`** What happens to work in the middle when the process is killed, or when a second copy runs beside it?
  Answer: where each piece of state lives, and a run of the kill.
  From: [12-factor](https://12factor.net/), 6 and 9.
- **`one-of-a-kind`** Of which part or place is there only one?
  Answer: each one, what stops without it, and why that is accepted.
  From: [C4, deployment](https://c4model.com/diagrams/deployment), [an outage](https://aws.amazon.com/message/41926/).
- **`new-to-project`** Which technology or provider did nobody in the project run before?
  Answer: each one, why what is there does not reach, and which one the build tries first.
  From: [Choose boring technology](https://mcfunley.com/choose-boring-technology).
