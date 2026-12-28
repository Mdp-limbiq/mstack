---
says: Build a feature, from its first path to the cases that people forget
---
# Building a feature

**When.** The user gets something new. Name the things that it adds and what each one may be, check outside data once where it enters, and make the shortest path that works. The rest is for one that crosses several parts.

1. **Read the path of something similar** that exists, from where the user starts to where the data ends. Copy its shape unless you can say what is wrong with it.
2. **Write the data first.** Name each thing, what it may and may not be, who writes it and who reads it. Most of the code follows from that.
3. **Put first what helps all that comes after:** a type that everybody shares, a test that opens the page. Take out dead code before you build beside it.
4. **Make one path whole,** the simplest case, from the screen or the command to the data and back. Commit it. It shows early what nobody thought of.
5. **Widen it one case at a time.** Each one starts from a state that works, changes one thing, and ends with a check that passes. A fault is then in the last thing that you did.
6. **Then the cases that people forget:** nothing yet, a lot, the second time, a failure in the middle, two at once, somebody with no permission, a slow answer.
7. **Read it as a whole.** If the new part is a special case in many places, the shape is wrong: change the shape and not the places.

Order the commits as an argument: what was prepared, the test that fails, what makes it pass. Whoever reviews follows them one by one.

If the doubt is what it should be, and not how to build it, build the smallest thing that settles it, outside of the product, look at it, and throw it away.

**How to know that it worked.** You did what the goal says, as a user, from an empty start. Each case of step 6 has an answer that you saw. Somebody who reads only the types can say what the feature does.

Adapted from pstack, by Lauren Tan (MIT): feature, foundational-thinking and sequence-verifiable-units. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
