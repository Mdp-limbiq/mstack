---
says: Write a document that somebody can follow, in English or in Spanish
---
# Writing for somebody who has to do something

**When.** You write or change a page that people or roles will read: a guide, a reference, the README, the text of a command.

## Before

1. **Who reads it, and what will they do after?** If you cannot say it, do not write it yet.
2. **Which of the four is it?** Do not mix two in one page: link them.
   - To learn: a first path, where each step shows something.
   - To do: the steps to one goal, for somebody who already knows the subject.
   - To look up: facts, complete and dry, in the same order as the thing that they describe.
   - To understand: why it is so, and what was left out.
3. **Look at the thing.** Run the command, open the page, read the code. Use the names that they have.

## The sentences

- The reader is "you". The present, and who does each thing: "the server closes the connection", and not "the connection is closed".
- An order is an order: "Run `x`". The condition goes before it: "If the port is taken, …".
- One idea in each sentence. If somebody has to go back to understand it, cut it in two.
- One name for each thing, always the same. Another name says that it is another thing.
- "It" and "this" point to one clear thing. If in doubt, repeat the name.
- "Only" and "not" go beside what they change.
- The usual case first, and the exceptions after.
- Lists for what is a list, and numbers when the order matters.

## Take out

- What does not change what the reader does or knows. A sentence that could be in the page of any other project says nothing about this one.
- "Simply", "easily", "just", "please", "note that", "in order to".
- Words that praise: powerful, robust, seamless, crucial. Give the fact or the number.
- "Not only this but that", three things where there are two, a last sentence that says the same again.
- Images that decorate. Say what happens.
- A promise about later versions.

## In Spanish

- Español neutro, sin voseo: «puedes», «haz», o impersonal. «Dinero», y no «plata».
- Frases cortas y completas, en el orden normal. Quien hace la acción va delante: «el servidor borra el archivo», y no «el archivo es borrado».
- Traduce la idea y no la frase. «Correr un comando» es «ejecutar un comando», «asumir» es «suponer», «eventualmente» no es «al final», y «aplicar a» no es «servir para».
- Pocos gerundios. «Se envió un correo que avisa…», y no «se envió un correo avisando…».
- Las palabras técnicas que todos usan en inglés se dejan en inglés. Para el dueño, escribe con palabras sencillas y sin nombres internos. Lo técnico va siempre con su nombre profesional en inglés.
- Mayúscula solo en la primera palabra de un título. Los signos se abren y se cierran: «¿…?».
- Sin frases de cierre ni construcciones del tipo «no es X, es Y».

## At the end

1. Follow the page from the start, in a clean place, doing only what it says. Correct where you had to know something more.
2. Run each command and open each link. Compare each number and each list with the code of this commit.
3. Read it aloud once. Where you stop, the reader stops.

**How to know that it worked.** Somebody who did not write it reaches the end without asking. Each thing that it says is true at this commit, and you saw it. It is shorter than your first version.

Adapted from pstack, by Lauren Tan (MIT): technical-writing and unslop. The part about Spanish is of mstack. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
