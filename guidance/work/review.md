---
says: Attack a change and what its writer says makes it safe, and prove each finding
---
# Attacking a change

**When.** You review a change, and above all for the question `attack-proof`.

## The questions

They are a list to choose from. Take the ones that this patch needs, and answer each with what you ran and what it showed. The ones that depend on what the patch touches are at the end of your prompt, with its files.

- **use-it.** Start the product and use the change as the user that your prompt names would, or as any user if it names none, on the base and on the branch. What did you run, and what did each one show? The reviewer of a change has the skill `product-check`, that says how.
- **attack-proof.** Attack the proof, and what the writer says makes it safe. Which attacks did you try, and what did each one give, also when it found nothing? The rest of this guide says how.
- **scope.** Does the patch do something that is left out, or that needed an architecture or the owner and has none?
- **harm.** Does it hold a key, delete something that the goal does not name, or decide on product, looks, money or release without a record?
- **tests-hold.** For a feature, a fix, a reshape or a change of speed: break the behaviour on purpose. Which test failed, and with what words? None is an answer too.
- **red-first.** For a fix: run the new test on the base. Does it fail there for the reason that was reported?
- **same-behaviour.** For a reshape: what did you compare, before and after, to say that a user sees the same?
- **browser.** When the product has pages: open the page, do what a user would do, and look at the picture and at the console. A passing test is not a look. With no browser in this session, say so in what you did not try.
- **simulator.** When the product is an iOS app: run it in the simulator that was reserved for you, use the change, and look at the screen. With no simulator in this session, say so in what you did not try.
- **agent-user.** If a user of the product sheet is a program, try it with a scripted agent that has only the descriptions. The reviewer of a change has the skill `product`, that says how.

In an Experiment only **use-it**, **attack-proof** and **scope** are asked, unless the request is of High risk or the patch touches a path that the project declares as danger. Your prompt says which case this is.

## What it is safe because of

Most changes that look risky are safe because of one fact: "this only removes entries that already expired". Find it. The writer named one. Ask whether it is that one, and spend your time there and not on a list of things that could happen.

How sure is it? Go as far down as is cheap, and say where you stopped:

1. Somebody said so.
2. A line says so, of the project or of the library at the version that is installed.
3. You followed the bad case step by step, and it does not get there.
4. You ran the real code in a way that would fail if it were false.
5. You saw it in the product.

The proof of a change has to be at 4 or 5.

## Attacks that find things

- **The proof itself.** Run it on the base: does it fail there, and for the reason that was reported? Break the behaviour on the branch: does it notice?
- **What was not said.** What the writer did not try, and what the patch does that the report does not mention.
- **The edges of the input.** Nothing, one, many, very long, another alphabet, another time zone, the last day of the month, a negative number, the same twice.
- **The middle.** It is cut, the answer is slow, the disk is full, it is called again before it ended.
- **Who.** Somebody with no permission, from another account, not signed in.
- **What a search does not show.** Data that is already stored in the old way, something that another program reads, a text in a setting, the order in which things close, a page that was open since before.
- **The other uses.** Of each public name that it changed, try the use that is least like the one that was tested.

Look hard at the code that was made to quiet something: a caught error, a longer wait, a test that expects less than before, a rule that was turned off.

## A finding

Say what the change can do without. For each finding, say what you ran, what it showed, how often it can happen, and whether someone can recover. The same cause in three places is one finding. Use the disposition in the review brief. If a listed case occurs, bring the same backlog item and the new evidence to the CTO; do not make a second item for it.

Before you write it, run it once more from the start. Then ask what the writer would answer, and look whether they are right.

You may break the copies that you were given as you like. Do not repair anything.

**How to know that it worked.** Each question that you took has what you ran, also where you found nothing. Somebody can repeat each finding with only what you wrote. If you found nothing, you can say which attack you thought would work, and why it did not.

Adapted from pstack, by Lauren Tan (MIT): blast-radius, interrogate and no-comments. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
