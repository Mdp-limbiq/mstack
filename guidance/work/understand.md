---
says: Learn how a part of the code works and why it is as it is, before you change it or ask
---
# Understanding code that is there

**When.** You have to change something and cannot say how it works, or why somebody made it like that. Also when a similar thing was tried and abandoned.

## How it works

1. Start where the user or another program enters, and follow one real case to where the data ends. Do not start from the list of files.
2. Run it once and look. What runs is often not what the name says.
3. For a large part, give two to four questions to subagents that only read, all at once: what enters, what is stored, what happens on failure, who else uses it. Each brings back files and lines, and not the text.
4. Write it for yourself in a few lines: the main things, the path, who owns each piece of data, and what would surprise somebody.

## Why it is so

1. Find the commit that made it: `git log --follow -p -- <file>`, `git log -L <from>,<to>:<file>`, `git log -S '<text>'`. The newest commit only moved it, most times. Go back to the one that decided.
2. Look in the records: `record_get` and `record_list`, for the decisions, the architectures, the items and the changes that were abandoned. The reason for something odd is often a fault that was repaired.
3. Look for its test. The name of a test says what somebody was afraid of.
4. Look at what looks defensive with care: a retry, a limit, a check that seems useless. Find what happened before you take it out.

## When the change is a question

1. Write the question, and what each possible answer would change. If no answer changes anything, say so and stop.
2. Read how it works now from where the user starts to where the data ends. Then look in the history for why.
3. Build the smallest thing that can answer it, and throw it away after.
4. Give the answer first, then what shows it, then what you did not check.
5. What has to be built after is an item. It does not go in this change.

## Say what you know

Keep three things apart: what a commit, a record or a run says; what follows from them; and what you suppose. "I found no reason" is a result, and a better one than a reason that you made up. When two sources disagree, say both.

Then turn it into what your change needs: what has to stay, what may change, what to avoid, and what you could not find out.

**How to know that it worked.** You can say what will happen with an input that you did not try, and when you run it that is what happens. For anything that you are about to remove, you can say who needed it and why they no longer do.

Adapted from pstack, by Lauren Tan (MIT): how, why, investigation and recall. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
