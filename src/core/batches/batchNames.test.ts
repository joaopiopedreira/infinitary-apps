import type { BatchChange } from "@shared/batches";
import { describe, expect, it } from "vitest";
import { failed, passed, REPO, setup } from "../../../tests/helpers/batchesHarness";
import { BatchNames } from "./batchNames";
import type { NameFilesOn } from "./nameRules";

// Intent: INF-23525's approved plan: "New batches keep the old name until that task's change
// merges, or until every listed check file at a new batch's base holds both names. An open batch
// never changes branch." `batchNames.bounded.test.ts` owns the rules over every order; this file
// owns that `Batches` asks them for a new batch alone.

const CI = ".github/workflows/ci.yml";
const change = (index: number, head: string): BatchChange => ({
  taskId: `t-${index}`,
  branch: `fm/task-${index}`,
  head,
  title: `fix(chart): label axis ${index} in local time`,
  body: "- One thing a person sees.",
  at: 1_000 * index,
});
const [FIRST, SECOND, NEXT, LAST] = [
  change(1, "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0"),
  change(2, "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"),
  change(3, "0f9e8d7c6b5a49382716f5e4d3c2b1a009182736"),
  change(4, "7e6d5c4b3a2918070f6e5d4c3b2a190817263544"),
] as [BatchChange, BatchChange, BatchChange, BatchChange];

function project() {
  let names: BatchNames | undefined;
  const checks = { [CI]: ["infinitary-batch/"] };
  /** The commit each batch's files were read at. */
  const bases: (string | undefined)[] = [];
  const home = setup(undefined, { names: () => names as BatchNames });
  names = new BatchNames({
    repos: home.repos,
    forgeFor: () => home.forge,
    now: () => 1_790_000_000_000,
    branches: async () => [...home.host.branches.keys()],
    read: async ({ before, name, at }): Promise<NameFilesOn[]> => {
      bases.push(at);
      const holding = (one: string) => (checks[CI].includes(one) ? [CI] : []);
      return [
        {
          branch: "main",
          commit: at ?? "main",
          checksOld: holding(before),
          checksNew: holding(name),
          othersOld: [],
          there: [CI],
        },
      ];
    },
    tasks: {
      add: () => ({ id: "t-names", key: "MET-9" }),
      remove: () => ({ id: "t-removal", key: "MET-10" }),
      withdraw: () => {},
      stands: () => "open",
    },
  });
  const save = async (name: string) =>
    (
      await (names as BatchNames).prepare(REPO, {
        batchBranch: name,
        batchBranchRules: "add-first",
      })
    )();
  const merge = async () => {
    home.host.report([passed("build")]);
    home.host.ready("clean");
    await home.pass();
    await home.pass();
  };
  return { home, checks, bases, save, merge };
}

describe("a batch while another branch name waits", () => {
  it("keeps the branch it opened with through a hold, a send-back and a restart, though its name is ready", async () => {
    const { home, checks, save } = project();
    home.approve(FIRST);
    home.approve(SECOND);
    await home.pass();
    const { branch, head } = home.open();
    expect(branch).toMatch(/^infinitary-batch\/[0-9a-f]{8}$/);

    await save("acme/batch-");
    checks[CI].push("acme/batch-");
    home.host.report([failed("build")]);
    await home.pass();
    await home.batches.answer(REPO, {
      action: "send-back",
      head,
      changes: [{ taskId: SECOND.taskId, reason: "its date test fails" }],
    });
    home.restart();
    await home.pass();
    expect(home.open()).toMatchObject({ branch });
    expect(home.open().head).not.toBe(head);
  });

  it("opens the next batches under the old name until the files at their base hold both", async () => {
    const { home, checks, bases, save, merge } = project();
    await save("acme/batch-");
    home.approve(FIRST);
    await home.pass();
    expect(home.open().branch).toMatch(/^infinitary-batch\/[0-9a-f]{8}$/);
    expect(bases.at(-1)).toBe(home.open().base);

    await merge();
    checks[CI].push("acme/batch-");
    home.approve(NEXT);
    await home.pass();
    expect(home.open().branch).toMatch(/^acme\/batch-[0-9a-f]{8}$/);
    expect(home.repos.get(REPO)?.batchBranch).toBe("acme/batch-");

    // The old name may leave only now that a batch under the new one merged with its checks.
    expect(home.repos.get(REPO)?.batchNames?.leaving?.[0]?.merged).toBeUndefined();
    await merge();
    expect(home.repos.get(REPO)?.batchNames?.leaving).toEqual([
      expect.objectContaining({ name: "infinitary-batch/", merged: true }),
    ]);
    home.approve(LAST);
    await home.pass();
    expect(home.open().branch).toMatch(/^acme\/batch-/);
  });
});
