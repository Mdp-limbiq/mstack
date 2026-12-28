---
says: Start the product and use it as a user would, with proof of what was seen
---
# Using the product to check it

**When.** You have to say what the product does, on the base and on the branch. A test that passes is not a look.

## Before you start it

Answer these from the project, and not from memory. The prompt says how it is started; the rest is in its documents and its scripts.

- **What does a user touch?** A page, a command, an app, an address that answers.
- **How is it started from nothing,** with its data and with somebody signed in? Use the test users of the project. Never a real account.
- **How is it used by a program?** What the project already has goes first: its own tests of the whole, a script. Then a browser for a page, a terminal for a command, a request for a server.
- **What can be kept as proof?** A picture, the output, the answer, the rows that were written.
- **Can two run at once?** Give the base and the branch their own port and their own data. If they cannot, one after the other, and say so.

## Starting it

1. Start the base first. If it does not work there, that is the first thing to know, and it is not of this change.
2. Wait until it can be used, and not until something answers: a page that loads its data, a prompt.
3. Check that it is the one that you think: the commit, the port, the folder. Looking at the wrong copy is the most common mistake.

## Using it

1. Do what the goal says, step by step, as somebody who does not know the code. Enter by the door that a user has, and not by an address that only you know.
2. Do the same on the branch. What did each one show?
3. Look at the picture, and at the console and the log. A page that looks right with an error behind it is a finding.
4. Look at the effect too: the file, the row, the message. What the page says is not always what happened.
5. Then what is around it: go back, load it again, do it twice, leave a field empty, a narrow screen, the longest name that you can think of.
6. Find things by their name or their label. A position on the screen changes and then you press another thing.

A mode that "does not really send" may still send. See what leaves before you trust its name.

## What you keep

For each thing that you say: what you did, what the base showed, what the branch showed. The action and its result, and not only the last screen. Keep the pictures and the outputs in your folder, and give their path.

## At the end

Stop what you started, by its number, and never everything that has that name. Delete the data that your run made. Keep the proof.

## When it cannot be done

If it does not start, write the exact command and its error. If there is no browser or no simulator in this session, say it in what you did not try, and do the part that you can: the request that the page makes, the function that the app calls. That is less than a look, so do not write it as one.

When the project has no written way to start and use it, and you found one, propose it as an item: the command, how to know that it is ready, how a user signs in, and how it is stopped. The next one will not have to look for it.

**How to know that it worked.** Somebody who was not here could repeat it with what you wrote, and would see the same. You can point at the moment in which the base and the branch differ.

Adapted from pstack, by Lauren Tan (MIT): create-verification-skill and maintain-verification-skill. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
