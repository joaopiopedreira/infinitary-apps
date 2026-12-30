import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { CREWMATE_WORDS } from "../../src/shared/crewTranscript";
import * as m from "../../src/shared/i18n/messages.generated";
import type { TaskDetail } from "../../src/shared/tasks";
import { scratchDir } from "../helpers/scratchDirs";
import { crewComposer, crewmateView, sentWords } from "./crewmateTab";
import { distantHome, drawnAfter, HOME, inReach, outOfReach, timesBack } from "./twoComputers";
import { seedRepo } from "./githubStub";
import { bubbleWords, conversation, conversationYou, mateBubble, yourBubble } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { measured, PERF_TAG } from "./perf";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import {
  expandDock,
  nowFrame,
  nowRow,
  nowRowGroup,
  openGroup,
  openRecord,
  recordBar,
  recordBarButton,
  recordCard,
  recordTab,
} from "./rails";
import { HELD_TURNS_MARKER, heldTurns } from "./scenarios/heldTurns";
import { stageAtRest } from "./stack";
import {
  boardEntry,
  boardMenu,
  boardTile,
  boardViewTab,
  dragTile,
  laneKeys,
  pressInBoard,
} from "./taskBoard";
import { taskTabs } from "./taskBrowser";
import { PICK, RUNNING, seedTwoModels } from "./twoModels";
import { regionShot, windowShot } from "./pictures";
import { focusOn, pressKey, pressWindowKey, typeInto } from "./windowKeys";

/**
 * Message and task presses show at once (primitives/predicted-changes.md). The
 * ask: "when i use my macbook to control my first mate on mac mini and i'm on
 * a slow network, almost every action i take has a delay. [...] many other
 * interactions throughout the app as well."
 *
 * Two apps, each with its own data, as two computers; the second controls the
 * first mate on the first through a link this journey holds and cuts. A press
 * is made while the link carries nothing, so what the window then shows can
 * only be its own drawing.
 *
 * Promised result: a sent message, a message taken back, a line to a crewmate,
 * its stop, and each change to a task stands on the strip, the row, the record
 * and the board with nothing yet at the first mate's computer; once the link
 * moves both agree and each press was made once; one that was refused or never
 * made goes back with the reason. Data: one project with a tag, its backlog, an
 * idle, an interrupted and a held crewmate. Completion signal: the task's
 * own record and the last turn, read at the first mate's computer. Platform
 * prerequisites: none beyond a desktop. Shared resources: none.
 */

const PROJECT = "repo-harbour";
const TAG = "charts";
const WORDS = "Chart the north basin first";
const MORE = "Then sound the south basin";
const NEXT_MONTH = 30 * 24 * 60 * 60 * 1000;

type Seed = { id: string; title: string } & Pick<
  Parameters<typeof seedTask>[1],
  "status" | "startPolicy" | "gate"
>;

const planned = (id: string, title: string): Seed => ({
  id,
  title,
  status: "queued",
  startPolicy: "on-request",
});
/** Work that waits for a date, so that a queued press never starts it. */
const waiting = (id: string, title: string): Seed => ({
  ...planned(id, title),
  gate: { kind: "at-time", until: Date.now() + NEXT_MONTH },
});
const idle = (id: string, title: string): Seed => ({ id, title, status: "idle" });
const held = (id: string, title: string): Seed => planned(id, `${title} ${HELD_TURNS_MARKER}`);

async function harbour(
  seeds: readonly Seed[],
  link?: { roundTripMs: number; loss?: number },
): Promise<Awaited<ReturnType<typeof distantHome>> & { key: (id: string) => string; tag: string }> {
  const userDataDir = scratchDir("infinitary-message-task-presses-");
  const { repoDir } = seedRepo(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, { id: PROJECT, path: repoDir, name: "harbour", key: "HAR", runsOn: null });
  const tasks = new TaskService({ db, strict: true });
  const keys = new Map(
    seeds.map((seed, index) => {
      const worktreeDir = join(userDataDir, "worktrees", seed.id);
      if (seed.status !== "queued") mkdirSync(worktreeDir, { recursive: true });
      const { key } = seedTask(tasks, {
        ...seed,
        repoId: PROJECT,
        intent: { goal: `${seed.title}.`, userWords: `${seed.title}.` },
        createdAt: Date.now() - 60_000 + index,
        ...(seed.status === "queued" ? {} : { worktreeDir }),
      });
      return [seed.id, key] as const;
    }),
  );
  db.close();
  const models = seedTwoModels(userDataDir);
  const two = await distantHome(
    () => launchApp({ ...models, scenarios: [heldTurns], env: { ...models.env, ...HOME } }),
    link,
  );
  // Both models at the level the seeded work runs at, so its menu lists one beside the other.
  await two.home.page.evaluate(
    async (models) => {
      for (const model of models)
        await window.infinitary.models.setSlotMembership(model, "medium", true);
    },
    [RUNNING.key, PICK.key],
  );
  await two.home.page.evaluate(async (name) => {
    const { projects } = await window.infinitary.tasks.board();
    const project = projects.find((one) => one.name === "harbour");
    if (!project) throw new Error("The seeded project is not on the board.");
    await window.infinitary.projects.tags({
      op: "add",
      projectId: project.id,
      name,
      description: "Sea charts.",
    });
  }, TAG);
  const tagId = () =>
    two.page.evaluate(
      async () =>
        (await window.infinitary.tasks.board()).projects.flatMap((one) => one.tags ?? [])[0]?.id ??
        "",
    );
  await expect.poll(tagId).not.toBe("");
  await resizeWindow(two.view.app, two.page, { width: 1440, height: 900 });
  // The rail hides the Tasks panel while it has no row to show.
  if (seeds.length > 0) await expandDock(two.page, "now");
  return Object.assign(two, { key: (id: string) => keys.get(id) as string, tag: await tagId() });
}

const detail = ({ page }: LaunchedApp, id: string): Promise<TaskDetail> =>
  page.evaluate((taskId) => window.infinitary.tasks.detail(taskId), id);
const heard = ({ page }: LaunchedApp) =>
  page.evaluate(async () => {
    const turn = await window.infinitary.conversation.lastTurn();
    return { you: turn?.you, takenBack: turn?.takenBack === true };
  });

const pin = (page: Page, id: string) => nowFrame(page).locator(`[data-now-pin="${id}"]`);
const start = (page: Page, id: string) => nowFrame(page).locator(`[data-now-start="${id}"]`);
const revert = (page: Page) => page.locator("[data-last-turn-revert]");
const recordPin = (page: Page) => recordCard(page).locator("[data-record-pin]");
const recordTags = (page: Page) => recordCard(page).locator("[data-record-tags-row]");
const tagItem = (page: Page) => page.getByRole("menuitemcheckbox", { name: new RegExp(`^${TAG}`) });
const modelMenu = (page: Page) => recordCard(page).locator("[data-record-model-menu]");
const menuItem = (page: Page, id: string) => page.locator(`[data-menu-item="${id}"]`);
const switchLine = (page: Page) => recordCard(page).locator("[data-record-switch]");

/** A press in a panel's page: Chromium hands a hidden window's native click to a frame unreliably. */
async function pressInPanel(control: ReturnType<typeof pin>): Promise<void> {
  await focusOn(control);
  await control.evaluate((button) => (button as HTMLElement).click());
}

async function openTags(page: Page): Promise<void> {
  await recordTags(page).locator("[data-record-tags]").getByRole("button").click();
  await expect(tagItem(page)).toBeVisible();
}

/** From the Crewmate tab, whose strip is not the record's own, to Info. */
async function showInfo(page: Page): Promise<void> {
  await pressKey(taskTabs(page).strip.locator('[data-task-tab="info"]'), "Enter");
  await expect(modelMenu(page)).toBeVisible();
}

/** Opens the model menu at the other model, which one press then picks. */
async function openPick(page: Page): Promise<void> {
  await modelMenu(page).click();
  await pressKey(menuItem(page, "level:medium"), "ArrowRight");
  await expect(menuItem(page, `model:medium:${PICK.key}`)).toBeVisible();
}

async function openBoard(app: LaunchedApp["app"], page: Page): Promise<void> {
  await pressWindowKey(app, "b", ["meta"]);
  await expect(boardEntry(page)).toBeVisible();
}

async function boardMove(page: Page, key: string, entry: string): Promise<void> {
  await pressKey(boardTile(page, key), "Space");
  await expect(boardMenu(page, key).menu).toBeVisible();
  await focusOn(boardMenu(page, key).entry(entry));
}

/** Starts a held crewmate from the first mate's computer and shows its Crewmate tab here. */
async function underway(
  two: Awaited<ReturnType<typeof harbour>>,
  id: string,
): Promise<ReturnType<typeof crewmateView>> {
  const { home, page } = two;
  await home.page.evaluate((taskId) => window.infinitary.task.run(taskId, "start-task"), id);
  await expect
    .poll(async () => (await detail(home, id)).activity, { timeout: 60_000 })
    .toBe("running");
  await openRecord(page, two.key(id), id);
  await pressKey(recordTab(page, "crewmate"), "Enter");
  const view = crewmateView(page, id);
  await expect(view).toHaveAttribute("data-crew-state", "working");
  return view;
}

const SIDE = process.env.INFINITARY_PICTURE_SIDE ?? "after";
const problems: string[] = [];
const file = (name: string) => test.info().outputPath(`${name}-${SIDE}.png`);
/** The view as it stands 0.6 s after a press, with the link carrying nothing. */
async function shoot(page: Page, name: string, region?: ReturnType<typeof pin>): Promise<void> {
  await page.waitForTimeout(600);
  if (!region) return void (await windowShot(page, file(name)));
  try {
    await regionShot(region, file(name));
  } catch (error) {
    problems.push(`${name}: ${String(error).split("\n")[0]}`);
    await windowShot(page, file(name));
  }
}
async function view1(two: Awaited<ReturnType<typeof harbour>>, name: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    problems.push(`${name}: ${String(error).slice(0, 400)}`);
    await windowShot(two.page, file(`${name}-stopped`)).catch(() => {});
  } finally {
    two.link.release();
    await two.page.waitForTimeout(2500);
  }
}
const panel = (page: Page) => page.locator('[data-side-panel="now"]');
const size = { width: 1280, height: 860 };

test("pictures of the talk", async () => {
  test.setTimeout(400_000);
  const two = await harbour([held("survey", "Survey the reef")]);
  const { page, link } = two;
  const prompt = promptInput(page);
  const strip = page.locator("[data-last-turn]");
  await resizeWindow(two.view.app, page, size);
  try {
    await view1(two, "message-sent", async () => {
      await prompt.fill("Good morning");
      await prompt.press("Enter");
      await expect(mateBubble(page)).toHaveAttribute("data-state", "reply", { timeout: 30_000 });
      await expect(mateBubble(page)).toContainText("The crew has it under way.", { timeout: 30_000 });
      await page.waitForTimeout(500);
      link.hold("to the home");
      await prompt.fill(WORDS);
      await prompt.press("Enter");
      await shoot(page, "message-sent");
    });
    await expect.poll(async () => (await heard(two.home)).you).toBe(WORDS);
    await expect(mateBubble(page)).toHaveAttribute("data-state", "reply", { timeout: 30_000 });
    await view1(two, "message-taken-back", async () => {
      link.hold("to the home");
      await yourBubble(page).hover();
      await revert(page).click();
      await shoot(page, "message-taken-back", strip);
    });
    const crew = await underway(two, "survey");
    await view1(two, "model-switch", async () => {
      await showInfo(page);
      await openPick(page);
      link.hold("to the home");
      await menuItem(page, `model:medium:${PICK.key}`).click();
      await shoot(page, "model-switch");
    });
    await view1(two, "crew-line", async () => {
      await pressKey(recordTab(page, "crewmate"), "Enter");
      link.hold("to the home");
      await focusOn(crewComposer(crew));
      await typeInto(crewComposer(crew), WORDS);
      await page.keyboard.press("Enter");
      await shoot(page, "crew-line", crew);
    });
    await view1(two, "crew-stop", async () => {
      link.hold("to the home");
      await crew.locator("[data-crew-stop]").click();
      await shoot(page, "crew-stop", crew);
    });
  } finally {
    await two.close();
  }
  throw new Error(`Pictures kept. Problems: ${JSON.stringify(problems)}`);
});

test("pictures of the tasks", async () => {
  test.setTimeout(500_000);
  problems.length = 0;
  const two = await harbour([
    planned("start", "Chart the harbour"),
    planned("pin", "Survey the reef"),
    waiting("move", "Sound the channel"),
    idle("close", "Fold the chart"),
    planned("drop", "Coil the lines"),
    { id: "resume", title: "Mend the sails", status: "interrupted" },
    planned("away", "Paint the buoy"),
  ]);
  const { page, link, key } = two;
  await resizeWindow(two.view.app, page, size);
  const board = () => boardEntry(page);
  try {
    await openGroup(page, "backlog");
    await view1(two, "row-pin-start", async () => {
      link.hold("to the home");
      await pressInPanel(pin(page, "pin"));
      await pressKey(start(page, "start"), "Enter");
      await shoot(page, "row-pin-start", panel(page));
    });
    await view1(two, "record-pin-tag", async () => {
      await openRecord(page, key("move"), "move");
      await openTags(page);
      link.hold("to the home");
      await pressKey(tagItem(page), "Enter");
      await page.keyboard.press("Escape");
      await recordPin(page).click();
      await shoot(page, "record-pin-tag");
    });
    await view1(two, "record-continue", async () => {
      await openRecord(page, key("resume"), "resume");
      link.hold("to the home");
      await recordBarButton(page, "next").click();
      await shoot(page, "record-continue");
    });
    await view1(two, "close-as-done", async () => {
      await openRecord(page, key("close"), "close");
      await recordCard(page).locator("[data-record-close-done]").click();
      link.hold("to the home");
      await pressKey(recordCard(page).locator("[data-record-close-done-confirm]"), "Enter");
      await shoot(page, "close-as-done");
    });
    await view1(two, "drop-task", async () => {
      await openRecord(page, key("drop"), "drop");
      await recordBarButton(page, "end").click();
      link.hold("to the home");
      await recordBarButton(page, "next").click();
      await shoot(page, "drop-task");
    });
    await view1(two, "board-drag", async () => {
      await openBoard(two.view.app, page);
      await pressInBoard(boardViewTab(page, "board"));
      await expect(boardTile(page, key("move"))).toHaveAttribute("data-board-lane", "backlog");
      link.hold("to the home");
      await dragTile(page, key("move"), "queued");
      await shoot(page, "board-drag");
    });
    void board;
    await view1(two, "row-refused", async () => {
      await two.without(async () => {
        await outOfReach(page);
        await pressInPanel(pin(page, "away"));
        await shoot(page, "row-refused", panel(page));
      });
    });
  } finally {
    await two.close();
  }
  throw new Error(`Pictures kept. Problems: ${JSON.stringify(problems)}`);
});
