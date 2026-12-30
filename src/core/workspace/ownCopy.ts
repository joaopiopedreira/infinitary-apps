import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { git } from "./git";
import { taskOfBranch } from "./taskBranches";
import { forgetTaskClone, repositoryAt } from "./taskClone";
import { taskCloneAt } from "./taskCloneFile";
import { assertCheckoutRoot } from "./unmergedWork";
import { COPY_MARK_PREFIX, copyMarkFor } from "./workspaceRefs";
import { pathExists, repositoryOf, worktreeAdmin } from "./worktreeLink";
import { commonDir, HANDOVER_REF } from "./worktreePool";

/**
 * Whether the folder at a task's recorded place is the task's own copy
 * (docs/task-record.md, "Only the task's own copy goes"). A person can move
 * or remove a copy and put a working copy of their own at its path, and what
 * the record says of the path then tells nothing about what stands there.
 */

/** A folder's place in its task's cleanup; `unread` when git cannot say whose checkout it is. */
export type FolderAtCopy = "none" | "own" | "foreign" | "unread";

/** What a removal answers when the folder was not the task's, so it stands as it was. */
export type FolderLeft = "folder-left" | undefined;

type RecordedCopy = {
  taskId: string;
  cwd: string;
  branch: string;
  repoDir: string;
  /** Read from a folder at an app's place that is a repository itself (`workspaceAt`). */
  standsAlone?: true;
};

/** True when `path` is `folder` itself or anywhere beneath it. */
export function holds(folder: string, path: string): boolean {
  const rel = relative(resolve(folder), resolve(path));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Marks the copy at `cwd` as `taskId`'s in its own git data, and in a note
 * the app keeps, since that data goes with the project's folder.
 */
export async function markCopy(cwd: string, taskId: string): Promise<void> {
  await markCheckout(cwd, taskId);
  if (!(await worktreeAdmin(cwd))) return;
  const note = copyNote(cwd);
  await mkdir(dirname(note), { recursive: true });
  await writeFile(note, await noteOf(cwd, taskId));
}

/**
 * Marks the copy at `cwd` as `taskId`'s, and as no other task's: a copy from
 * the pool still has the mark of the task before it. The first mark's commit
 * stays, so the mark never moves onto a commit the task made and hides it
 * from a reading of what no ref holds.
 */
export async function markCheckout(cwd: string, taskId: string): Promise<void> {
  const mark = copyMarkFor(taskId);
  const marks = await copyMarks(cwd);
  for (const other of marks)
    if (other.startsWith(COPY_MARK_PREFIX) && other !== mark)
      await git(cwd, ["update-ref", "-d", other]);
  if (!marks.includes(mark)) await git(cwd, ["update-ref", mark, "HEAD"]);
}

/** Drops the note `markCopy` left, once the copy there is gone. */
export async function forgetCopy(cwd: string): Promise<void> {
  await rm(copyNote(cwd), { force: true });
}

/** Never among the copies, whose folder each computer lists. */
function copyNote(cwd: string): string {
  return join(resolve(cwd, "..", "..", "copy-notes"), `${basename(cwd)}.json`);
}

/** The task and its worktree's own `.git` file, which stays the same file when the folder is moved. */
async function noteOf(cwd: string, taskId: string): Promise<string> {
  const { ino, birthtimeNs } = await stat(join(cwd, ".git"), { bigint: true });
  return JSON.stringify({ taskId, git: `${ino}:${birthtimeNs}` });
}

async function notedAs(cwd: string, taskId: string): Promise<boolean> {
  const noted = await readFile(copyNote(cwd), "utf8").catch(() => null);
  return noted !== null && noted === (await noteOf(cwd, taskId).catch(() => undefined));
}

/**
 * The one rule every cleanup asks before it saves from, moves or deletes a
 * folder. A copy is the task's by its mark; `HANDOVER_REF` marks one the pool
 * was still handing over when a start was cut short. One with no mark was
 * made before copies had them, and is the task's only on the task's own
 * branch in its own repository. One whose project is gone is the task's only
 * by the app's note of it. A task that works in its project's folder
 * has no copy to tell apart, so that folder is its own.
 */
export async function folderAtCopy(copy: RecordedCopy): Promise<FolderAtCopy> {
  const { taskId, cwd, branch, repoDir } = copy;
  if (!cwd || !(await pathExists(cwd))) return "none";
  if (copy.standsAlone) return "foreign";
  if (repoDir && holds(cwd, repoDir)) return "own";
  try {
    // A clone's git folder is a folder: a linked worktree there took its place.
    const admin = taskCloneAt(cwd) && (await worktreeAdmin(cwd));
    if (admin && basename(dirname(admin)) === "worktrees") return "foreign";
    await assertCheckoutRoot(cwd);
    const marks = await copyMarks(cwd);
    if (marks.includes(copyMarkFor(taskId)) || marks.includes(HANDOVER_REF)) return "own";
    if (marks.length) return "foreign";
    const head = await git(cwd, ["rev-parse", "--symbolic-full-name", "HEAD"]);
    if (!head.startsWith("refs/heads/")) return "foreign";
    const project = await repositoryAt(cwd);
    if ((await commonDir(project)) !== (await commonDir(repoDir))) return "foreign";
    const on = head.slice("refs/heads/".length);
    return on === branch || (await taskOfBranch(project, on)) === taskId ? "own" : "foreign";
  } catch {
    return (await notedAs(cwd, taskId)) ? "own" : "unread";
  }
}

/**
 * What the feed says of a folder with no record that git reads as no working
 * copy: the project it was made from is no longer where it was, it is no
 * working copy at all, or `unread` when it is one git fails on.
 */
export async function whyUnread(
  folder: string,
): Promise<"recordFolderProjectMoved" | "recordFolderNotTaskCopy" | "unread"> {
  const admin = await worktreeAdmin(folder);
  if (admin && !(await pathExists(repositoryOf(admin)))) return "recordFolderProjectMoved";
  return admin || (await pathExists(join(folder, ".git"))) ? "unread" : "recordFolderNotTaskCopy";
}

/**
 * The task's copy as a cleanup may act on it: with another's folder in its
 * place, the copy counts as a missing one, so only the task's branch is read,
 * saved and removed. `left` names that folder.
 */
export async function copyToCleanUp<T extends RecordedCopy>(
  copy: T,
): Promise<{ copy: T; left?: string }> {
  if ((await folderAtCopy(copy)) !== "foreign") return { copy };
  // The app's git would read that folder by the settings of the clone that stood there.
  await forgetTaskClone(copy.cwd);
  return { copy: { ...copy, cwd: "" }, left: copy.cwd };
}

/**
 * Deletes the task's branch left with no folder; answers whether it is gone.
 * It stays while a working copy has it checked out, as the task's own does
 * once a person moved it: git refuses to delete it then.
 */
export async function removeLeftBranch(repoDir: string, branch: string): Promise<boolean> {
  // A folder removed without git leaves its bookkeeping, which holds the branch.
  await git(repoDir, ["worktree", "prune"]);
  const copies = await git(repoDir, ["worktree", "list", "--porcelain"]);
  // i18n-exempt: Git's porcelain output uses the literal field name branch in every locale.
  if (copies.split("\n").includes(`branch refs/heads/${branch}`)) return false;
  await git(repoDir, ["branch", "-D", branch]);
  return true;
}

async function copyMarks(cwd: string): Promise<string[]> {
  const found = await git(cwd, [
    "for-each-ref",
    "--format=%(refname)",
    COPY_MARK_PREFIX,
    HANDOVER_REF,
  ]);
  return found.split("\n").filter(Boolean);
}
