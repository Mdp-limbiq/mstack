---
says: Have an architecture attacked before it is decided, and take it to the owner already attacked
---
# Attacking an architecture before it is decided

**When.** An architect handed one over, and somebody has to decide it. The program keeps who closed it and with which words, and lets only the owner close a target or one of High risk. How many readers attack it, and which, is here.

## Who reads it

- **Low risk:** there is no architecture, so nobody reads one.
- **Medium:** the CTO that asked reads it. It may ask for one reader when a part is outside what it knows, or when the architecture adds a provider.
- **High, and the target of a new project:** before the owner sees it, one reader attacks the whole and one more attacks each hard point. A hard point is one that the architecture marks `door`, `irreversible` or `novel`, or one where a mistake loses data, money or keys. One of High risk with no hard point is not ready: send it back to its architect.

## How

1. **Ask for all the readings in one turn,** so that they run at the same time: `architecture_read <name> --whole` for the whole, and `architecture_read <name> --point <point>` for each hard point. With neither flag the reader gets the problem and the text and looks for something simpler: that one is for a Medium architecture. The architect asks for them when it hands over a target or one of High risk. The CTO that decides checks that the whole and each hard point have a reader, and asks for the one that is missing.
2. **Each reader is another session.** It never sees how the architect reasoned. The reader of a point gets that point and its decision, and nothing else.
3. **A reader reports once,** with what it found as concrete cases, each with what it ran or read. The program keeps each report inside the architecture, and tells the architect, who asked and who decides.
4. **The architect answers every finding** when all the reports are in: it corrects the text, or writes why not, with what it ran or read. It hands the architecture over again, and says at its top what changed since the last time.
5. **There is one round.** Ask for another reading only when a correction changed a decision that a reader attacked: then one reader, for that point.

## A disagreement

There is no judge. When the architect does not accept a finding, the architecture keeps both under the heading `Disagreements`: what the reader says, with its case, and what the architect answers, with its evidence. The general CTO resolves it, and writes which one holds and why. When it is about product, money, deletion or release, or the architecture is one that the owner closes, it goes to the owner as it is written, with the rest.

## To the owner

The CTO that decides a target or an architecture of High risk calls `ask_owner` with `architecture` and its name, and nothing else. The program shows the owner the exact text: the architecture, its points, what each reader found and what the architect corrected, and any disagreement. The owner closes it or corrects it.

- **Closed:** call `architecture_decide <name> --decision <id>` with the id of that answer. The architecture keeps the owner's words.
- **Corrected:** send the owner's words to the architect, as they are. It corrects the text and hands it over, and you ask again, with the earlier decision in `replaces`. An answer to a text that changed afterwards closes nothing.

In an Experiment the architecture of a new project is the basic one, that its first writer writes in a few lines and sends to the general CTO. The general CTO asks with `ask_owner`, with that text as its case and two options, close it as it is or correct it, and sends the owner's words to the writer, who builds only after the message that the owner closed it.

So that the owner can read it, the architecture starts with a page in plain words: what is built, its cost in money, what is left out, and its doubts, listed. In a Pilot or a Product it has its drawings, each with what it shows.

A Medium architecture is closed by the CTO that decides it, with `architecture_decide` and one line of why. Then that CTO tells the general CTO, who tells the controller in a note: what was decided, any new provider, and that it costs nothing. A provider that costs money is the owner's question before anything is decided, and so is anything that deletes data, whatever it costs.

## Before you decide

- Every finding is corrected, answered, or written as a disagreement that somebody resolved.
- No point is `open`. A point that is `to-confirm` names the item that measures it, and nothing else is opened over it until that item ran. When the measure fails, ask for the point to be decided again.
- A question to the owner that the architecture depends on has its answer. An answer that came after the hand-over goes to the architect first.
- When the target, a stage or a point changed after the hand-over, the architect reads it again before you decide.
- One about infrastructure, or one of a stage, has what the infrastructure CTO adds to it.

If the readers keep finding faults in the same place, the architecture is wrong there: ask for that part again, smaller. Do not ask for a third reading of the same text.

**How to know that it worked.** The owner reads one text and can say yes or no. Nothing in it surprises the writers later.
