---
says: Make something faster or lighter, with numbers that hold and that say what limits them
---
# Making it faster, with numbers

**When.** The goal is a time, a size, an amount of memory or a cost.

## The measure

1. **Write the result that would change a decision,** before you measure: "worth it over 20%, with 60,000 rows".
2. **Measure what somebody waits for,** with data of a real size. A small part that is ten times faster and takes 1% of the wait gives 1%.
3. **Make it one command** that prints the number, how many errors there were and how much work was done. Check that it can see a difference: a light case and a heavy one must come out apart. Then do not touch it again.
4. **Run it at least five times,** the base and your branch in turns, so that a warm cache or a busy computer favours neither. Give the middle value and the range. If they overlap, there is no difference that you can claim.

## Where the time goes

Take a profile in a run that you do not report, because looking also costs. Name what limits the result: one core, a lock, the disk, the network, or the program that sends the work. If you cannot say why it is not twice as fast, you do not know what you measured.

Then try in this order, and stop when the goal is met:

1. Do not do it: nobody uses the result.
2. Do it once, and keep it.
3. Do it fewer times.
4. Do it later, or while nobody waits.
5. Do several at once.
6. Do it in a cheaper way.

## Each attempt

One idea, one change, one measurement. Say first what you expect. If it does not move the number past the noise, take it out whole. "It may help" is not kept. Write one row for each attempt, also for the ones that failed: the idea, before, after, kept or not. After several failures, look at another kind of idea before you give up.

## Doubts to clear before you believe a number

- Did it really happen? Rows written, bytes read, the result used.
- Did it fail? An error is often very fast.
- Was each side run as in production, with its real settings, or was one left as it came?
- Is it possible? Removing something that takes 10% cannot give more than about 11%.

**How to know that it worked.** You can say: from this to that, in so many runs, with this range, limited by this. The result is still right. Nothing else got slower: you looked at memory, at the start, and at the small case. You say what was given up for it, also when it is only code that is harder to read.

Adapted from pstack, by Lauren Tan (MIT): perf-issue, hillclimb, explain-the-number and benchmark-checklist. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
