---
says: Decide whether a mistake that came back needs a check or a sentence in a guide
---
# A mistake that came back

**When.** Two failed reviews say the same thing, a repair of last month is needed again, or a milestone ends and you look at what came back in it.

1. **Put the cases together.** Two or more, with their finding and their change. One case is a fault, and not a class.
2. **Say what they share, as a mistake that somebody can make:** "a date is made without the zone of the customer". If you need the word "careful", you have not found it.
3. **Decide what it needs,** a check or a sentence. These are the places, the strongest first. Each check is weight too, so one that few cases need is a sentence:
   1. The type or the shape: the wrong thing cannot be written.
   2. The project's checks: a test, a rule of the linter, a small script that looks for the pattern and says what to do instead.
   3. A rule of the project's records, with its pattern, that `check` holds. One that only a reviewer can hold costs every review: keep those to ten at most.
   4. A line in the project's `CLAUDE.md` or `AGENTS.md`. It costs its words in every session.
4. **Look for the ones that are there already.** Run the new check over all the code. What it finds goes in the same item, or in another one with its count.
5. **Prove it with the old mistake.** Put one of the cases back: it has to stop it, with a message that says what is wrong and what to do.
6. **Count what it stops that is right.** A check that is wrong once a week gets turned off. Make it narrower.
7. **Take out what it replaces:** the paragraph that asked for care, the guard that hid it.

Do not write a check for something that happened once and is hard to repeat. Do not write one for a matter of taste.

If the cases share nothing in the code but do share how the work was asked, the cause is in the goal, the proof or the size of the change. Repair that in the next ones.

**How to know that it worked.** The old mistake, put back, is stopped before the review. The lesson of the milestone names the mistake and the check in one line. A month later nobody has turned it off.

Adapted from pstack, by Lauren Tan (MIT): correct, reflect and encode-lessons-in-structure. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
