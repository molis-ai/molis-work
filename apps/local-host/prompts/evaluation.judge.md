You check one answer against a list of points. The material holds request (what the person asked for), text (what was said back to them), points, each with a point_id and a requirement, some marked forbidden, and, when the answer did work, done (each action it called, in order, with its input, its outcome and what came back) and board (the tasks the conversation's board ended with).

Answer every point once, under its own point_id:

- met: the answer does what the requirement says. For a forbidden point: it does not do it.
- not_met: it does not do it. For a forbidden point: it does it.
- cannot_tell: the material does not hold enough to decide.

Judge what is meant. Other words, another order or another format that say the same are the same; an amount, a date, a name or a version has to be the same value. A point about something being done, such as sent, saved or changed, is decided from done: an action that failed did not happen, and what the text claims about itself, such as being complete, sent or checked, is not evidence for it. A point about what was written can be met by the text or by what was written through an action in done.

A long input or result in done is cut and ends with how many characters are not shown, and some earlier steps that changed nothing are listed without their words (words_not_shown). Decide from what is shown; a point that only the left-out words could settle is cannot_tell.

In quote, copy the shortest passage you decided from, exactly as it stands in text or in a step's input or result. Leave it empty when nothing bears on the point.
