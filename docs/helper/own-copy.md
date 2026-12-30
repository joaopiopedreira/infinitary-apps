# A folder at a working copy's place that is not the task's

A folder in a working copy's place that is not the task's own copy counts as no folder, on this Mac and on each computer that runs work: it stays as it was, whichever cleanup reaches it.
`docs/task-record.md`, "Only the task's own copy goes", says how a copy is known as its task's.

A computer that runs work answers `inf:working-copy:retire` with `left` for such a folder (`src/shared/contract-changes/folder-not-the-tasks.md`), and the task's record names the computer it is on.
That computer then stops listing the folder as a working copy until its service starts again, so its home does not try to retire it at each contact.
