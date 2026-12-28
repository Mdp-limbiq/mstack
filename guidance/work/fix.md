---
says: Repair a fault, find its cause, read a profile or a dump, or stop after two repairs that did not work
---
# Finding the cause of a fault

**When.** You repair something. The first part is enough most times; the rest is for when it does not reproduce, the cause hides, you have a profile, a trace or a dump, or two attempts failed.

## The steps

1. Reproduce it where the user sees it, before any theory. Write the test that fails for that reason and commit it alone, without `check`.
2. Follow the symptom to the first step that is wrong. Try first the check that rules out the most causes.
3. Ask whether the state that broke the code may exist. If it may, the code that broke on it is the cause. If it never should, find what made it: a guard there hides the fault.
4. Fix it there. Take out what you added for a theory that was wrong.
5. Look for the same fault in other places. Repeat step 1: the test passes, and so does the use.

## It does not reproduce

1. Go where the user was, with the same data, the same settings and the same version. A test of one function is not that place.
2. Make the trigger stronger: less memory, a slower network, two at once, the hour of the report, a restart in the middle.
3. If it still does not fire, write what each part receives and gives, at the borders between them, and use it until it does.
4. When it fails only after a restart, look first at what is kept: settings, caches, locks, files that were left halfway.

## The cause hides

1. Write the explanations that are possible. For each, one observation that would come out differently if it were true.
2. Try first the one that rules out half of what is left. Cut the path in two, or the history: `git bisect` with a script that says yes or no.
3. Read the real state while it runs. A theory made from reading the code is a guess until a run shows it.
4. At each step ask why, until the answer is a wrong decision in the code and not the result of another one.
5. Take out what you added for an explanation that was wrong, before you try the next one.

A guard, a retry, a caught error that says nothing, or a value forced into its limits is usually a fault that is being hidden.

## You have a profile, a trace or a dump

1. Do not read it line by line. Turn it into rows (one for each sample or object) and ask with a query. Keep the result and not the file.
2. Slow: follow the heaviest call down to the line that spends the time. Memory that grows: follow who holds the object, up to what never lets it go. Stopped: find what waits, and for what.
3. Give the file and the line. Without them it is a sign, and not a cause.
4. With one capture you have the best explanation. With another, taken after the repair, you have the proof.

## Two attempts failed

1. Stop repairing. Write down what both attempts took for granted. It is often something that nobody said: which process runs this code, who writes that value, that the test exercises the path.
2. Choose the one that, if false, would explain everything. Find an observation that would come out differently, and make it.
3. If it was false, start again from there. If it was true, go to the next one.
4. If the same part is always the one that breaks, change what puts it in that state. Something that cleans up after it leaves the cause in place.

## When a test first is not worth it

If the test would need a large new setup, mostly stand-ins, or a wait for a time, use the closest check that runs: a script, a command, a recorded page. Say in your report which one and why. A test that would pass with the fault still there is worse than none.

**How to know that it worked.** The first reproduction fails on the base and passes on your branch, in the place where the user saw it. You can say the cause in one sentence that names the line, and that sentence also explains every other symptom. You looked for the same fault in other places and can say what you found.

Adapted from pstack, by Lauren Tan (MIT): bug-fix, tdd, fix-root-causes, attack-the-premise, runtime-forensics and trace-forensics. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
