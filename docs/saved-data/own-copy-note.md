# The note of a task's own copy

Beside the folder of working copies,
`copy-notes/<task>.json` is a note of each task's copy (`markCopy`,
`src/core/workspace/ownCopy.ts`):
the task,
and the number and birth time of the copy's `.git` file.
It is read only when git can no longer read the copy, as once its project's folder is gone (`docs/task-record.md`, "Only the task's own copy goes").
The removal of the copy removes it, and so does a cleanup that leaves another folder there.

A copy made before the note has none, and neither does a copy the computer's own service handed over to the first mate's app there: with its project gone, such a copy is left and said so.
An older build never reads the note.
A task's own clone has none, since its git data is its own.
