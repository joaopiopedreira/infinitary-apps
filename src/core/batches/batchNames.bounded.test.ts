import type { OpenBatch } from "@shared/batches";
import { afterAll, describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { BatchNames, NAMES_READ_MS } from "./batchNames";
import type { AddingTask, NameFilesOn } from "./nameRules";

// Intent: INF-23525, from the captain's ask, "when user changes the batch branch name, all their
// CI workflows may still be tied to the old one", answered by the approved plan's three rules:
// 1. No batch opens under a name a listed check file lacks unless Use it now was pressed.
// 2. A saved name that waits is never lost or taken over by a batch that was forming: Keep, or
//    another name, pressed while a batch reads its files, stands.
// 3. The old name never comes out early: only once a batch under the new name merged with its
//    checks passed, while no batch or branch has the old name, no name waits, the task that adds
//    the new name is closed and every check file that holds the old name holds the new one.
//
// Bounded check: every sequence of up to `BOUND` events below from each of `STARTS`, on the real
// `BatchNames` over the project's real record. The files, branches and tasks are the stand-ins:
// a project whose two check files hold a set of names each, which a task's merge changes.

const REPO = "repo-meter";
const A = "infinitary-batch/";
const B = "acme/batch-";
const C = "train/";
const FILES = [".github/workflows/ci.yml", ".github/workflows/deploy.yml"] as const;
const BOUND = 3;

const EVENTS = [
  "save-b",
  "save-c",
  "keep",
  "use-b-now",
  "task-merges",
  "task-merges-half",
  "task-closes",
  "someone-adds-b",
  "batch-starts",
  "batch-reads-slowly",
  "batch-merges",
  "batch-merges-on-declared-checks",
  "reads-fail",
  "time-passes",
  "restart",
] as const;
type Event = (typeof EVENTS)[number];

/** Each start, and what `BOUND` events after it reach: a waiting name taken, an old name coming out. */
const STARTS: Record<string, { events: readonly Event[]; reaches: ("taken" | "removals")[] }> = {
  "a project that never changed its name": { events: [], reaches: ["taken"] },
  "a batch open under the old name while the new one waits": {
    events: ["batch-starts", "save-b"],
    reaches: ["taken"],
  },
  "a new name taken from its task": {
    events: ["save-b", "task-merges", "batch-starts"],
    reaches: ["taken", "removals"],
  },
  "a batch merged under the new name": {
    events: ["save-b", "task-merges", "batch-starts", "batch-merges"],
    reaches: ["taken", "removals"],
  },
  "an old name on its way out": {
    events: ["save-b", "task-merges", "batch-starts", "batch-merges", "time-passes"],
    reaches: ["taken", "removals"],
  },
  "a name used at once": {
    events: ["save-b", "use-b-now", "batch-starts"],
    reaches: ["removals"],
  },
};

type Task = { id: string; adds?: string; takesOut?: string; state: AddingTask };

const db = freshDatabase();
const repos = new RepoRegistry(db, "/fleet");
seedProject(db, {
  id: REPO,
  name: "meter",
  path: "/code/meter",
  origin: "https://github.com/acme/meter.git",
  delivery: "queue-pr",
});
afterAll(() => db.close());

/** An assertion per step is most of a run's time, so only a broken rule reaches `expect`. */
function holds(ok: boolean, why: () => string): void {
  if (!ok) expect.fail(why());
}

class World {
  now = 1_790_000_000_000;
  files = new Map<string, Set<string>>(FILES.map((path) => [path, new Set([A])]));
  tasks: Task[] = [];
  /** The open batch's branch, where the project lives. */
  open: string | undefined;
  failing = false;
  /** A batch whose files were read and which is not recorded yet. */
  forming: Promise<() => string> | undefined;
  names = this.start();

  // What the person asked for, kept apart from the code under test.
  /** The check files that named the name in use when each name was saved to wait. */
  owed = new Map<string, readonly string[]>();
  /** The name in use now, as the opened batches and the person's presses say it. */
  inUse = A;
  waiting: string | undefined;
  /** A batch under the name in use merged with its checks passed. */
  shown = false;
  seen = { taken: 0, removals: 0 };

  constructor(private readonly said: () => string) {
    repos.recordBatchNames(REPO, { inUse: A });
  }

  start(): BatchNames {
    return new BatchNames({
      repos,
      forgeFor: () => ({ defaultBranch: async () => "main" }),
      now: () => this.now,
      branches: async () => ["main", ...(this.open ? [this.open] : [])],
      read: async ({ before, name, listed }) => {
        if (this.failing) throw new Error("could not read from the remote repository");
        return this.read(before, name, listed?.main ?? []);
      },
      tasks: {
        add: (_repo, { name }, _files, id) => {
          const open = this.tasks.find((task) => task.id === id);
          if (open) {
            holds(open.state === "open", () => `${this.said()}: a closed task was handed a name`);
            open.adds = name;
            return { id: open.id, key: open.id };
          }
          return this.file({ adds: name });
        },
        remove: (_repo, { name }) => {
          this.mayLeave(name);
          this.seen.removals += 1;
          return this.file({ takesOut: name });
        },
        withdraw: (id) => {
          const task = this.tasks.find((one) => one.id === id);
          if (task?.state === "open") task.state = "closed";
        },
        stands: (id) => this.tasks.find((task) => task.id === id)?.state ?? "closed",
      },
    });
  }

  private file(task: Omit<Task, "id" | "state">) {
    const id = `t-${this.tasks.length + 1}`;
    this.tasks.push({ id, state: "open", ...task });
    return { id, key: id };
  }

  private read(before: string, name: string, listed: readonly string[]): NameFilesOn[] {
    const holding = (one: string) => FILES.filter((path) => this.files.get(path)?.has(one));
    return [
      {
        branch: "main",
        commit: "9d1c7e2a4b6f8091a3c5e7d9f1b3a5c7e9d1f3b5",
        checksOld: holding(before),
        checksNew: holding(name),
        othersOld: [],
        there: FILES.filter((path) => listed.includes(path)),
      },
    ];
  }

  /** Rule 3, from the world itself. */
  private mayLeave(name: string) {
    const broken = [
      name === this.inUse && "it is in use",
      this.waiting !== undefined && `${this.waiting} waits`,
      !this.shown && "no batch under the name in use merged with its checks",
      this.open?.startsWith(name) && `${this.open} is open`,
      this.tasks.some(({ adds, state }) => adds === this.inUse && state === "open") &&
        "the name in use is still being added",
      [...this.files.values()].some((held) => held.has(name) && !held.has(this.inUse)) &&
        "a check file holds it alone",
    ].filter(Boolean);
    holds(!broken.length, () => `${this.said()}: ${name} came out though ${broken.join(", ")}`);
  }

  private async save(name: string, how?: "add-first" | "use-now") {
    const holding = FILES.filter((path) => this.files.get(path)?.has(this.inUse));
    const before = this.inUse;
    try {
      const save = await this.names.prepare(REPO, {
        batchBranch: name,
        ...(how ? { batchBranchRules: how } : {}),
      });
      await save();
    } catch (caught) {
      // Files that cannot be read refuse a name to save, and nothing else does.
      holds(this.failing, () => `${this.said()}: ${String(caught)}`);
      return;
    }
    if (name === before) this.waiting = undefined;
    else if (how === "use-now" || !holding.length) {
      this.owed.delete(name);
      this.inUse = name;
      this.waiting = undefined;
      this.shown = false;
    } else {
      this.owed.set(name, holding);
      this.waiting = name;
    }
  }

  private merges(task: Task | undefined, files: readonly string[]) {
    if (!task) return;
    task.state = "merged";
    for (const path of files) {
      if (task.adds) this.files.get(path)?.add(task.adds);
      if (task.takesOut) this.files.get(path)?.delete(task.takesOut);
    }
  }

  private opens(name: string) {
    this.open = `${name}0badcafe`;
    if (name !== this.inUse) {
      holds(
        name === this.waiting,
        () => `${this.said()}: a batch took ${name}, which nobody saved`,
      );
      this.seen.taken += 1;
      this.inUse = name;
      this.waiting = undefined;
      this.shown = false;
    }
    for (const path of this.owed.get(name) ?? [])
      holds(
        this.files.get(path)?.has(name) === true,
        () => `${this.said()}: a batch opened under ${name}, which ${path} lacks`,
      );
  }

  private async forms() {
    const forming = this.forming;
    this.forming = undefined;
    if (forming && !this.open) this.opens((await forming)());
  }

  private chooser() {
    const repo = repos.get(REPO);
    if (!repo) throw new Error("the project is gone");
    return this.names.forBatch(repo, "9d1c7e2a4b6f8091a3c5e7d9f1b3a5c7e9d1f3b5");
  }

  private async batchMerges(declared: boolean) {
    if (!this.open) return;
    const branch = this.open;
    this.open = undefined;
    if (!declared && branch.startsWith(this.inUse)) this.shown = true;
    this.names.merged(
      REPO,
      { branch, merging: { since: this.now } } as never as OpenBatch,
      declared,
    );
  }

  async take(event: Event) {
    const forming = this.forming;
    const task = this.tasks.find(({ state }) => state === "open");
    if (event === "save-b") await this.save(B, "add-first");
    if (event === "save-c") await this.save(C, "add-first");
    if (event === "keep") await this.save(this.inUse);
    if (event === "use-b-now") await this.save(B, "use-now");
    if (event === "task-merges") this.merges(task, FILES);
    if (event === "task-merges-half") this.merges(task, FILES.slice(0, 1));
    if (event === "task-closes" && task) task.state = "closed";
    if (event === "someone-adds-b") for (const held of this.files.values()) held.add(B);
    if (event === "batch-starts" && !this.open && !forming) this.opens((await this.chooser())());
    if (event === "batch-reads-slowly" && !this.open && !forming) {
      this.forming = this.chooser();
      await this.forming;
      return;
    }
    if (event === "batch-merges") await this.batchMerges(false);
    if (event === "batch-merges-on-declared-checks") await this.batchMerges(true);
    if (event === "reads-fail") this.failing = !this.failing;
    if (event === "time-passes") {
      this.now += NAMES_READ_MS;
      await this.names.sweep();
    }
    if (event === "restart") {
      this.forming = undefined;
      this.names = this.start();
      await this.names.sweep();
    }
    if (forming) await this.forms();
    const { batchBranch = A, batchNames } = repos.get(REPO) ?? {};
    const says = batchNames?.wait?.name;
    holds(says === this.waiting, () => `${this.said()}: ${says} waits, not ${this.waiting}`);
    holds(batchBranch === this.inUse, () => `${this.said()}: ${batchBranch}, not ${this.inUse}`);
    for (const { takesOut, state } of this.tasks)
      holds(
        state !== "open" || !takesOut || ![this.inUse, this.waiting].includes(takesOut),
        () => `${this.said()}: an open task takes ${takesOut} out`,
      );
  }
}

function* sequences(length: number): Generator<Event[]> {
  if (length === 0) return yield [];
  for (const first of EVENTS) for (const rest of sequences(length - 1)) yield [first, ...rest];
}

describe("a project's change from one batch branch name to another", () => {
  for (const [from, { events: start, reaches }] of Object.entries(STARTS))
    it(`opens no batch under a name its check files lack and takes no name out early, in every order of ${BOUND} events after ${from}`, async () => {
      const seen = { taken: 0, removals: 0 };
      for (const events of sequences(BOUND)) {
        const order = [...start, ...events];
        let at = 0;
        const world = new World(() => order.slice(0, at + 1).join(", "));
        // The last tick acts on what the events left, and the batch after it takes its name.
        for (const event of [...order, "time-passes", "batch-starts"] as const) {
          await world.take(event);
          at += 1;
        }
        seen.taken += world.seen.taken;
        seen.removals += world.seen.removals;
      }
      // The rules are never held by nothing happening.
      for (const what of reaches) expect(seen[what], what).toBeGreaterThan(0);
    });
});
