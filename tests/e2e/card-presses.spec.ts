import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Locator, expect, type Page, test } from "@playwright/test";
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
import { regionShot, windowShot } from "./pictures";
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
  "status" | "startPolicy" | "gate" | "kind"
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
        repoId: seed.id === "bare" ? null : PROJECT,
        intent: { goal: `${seed.title}.`, userWords: `${seed.title}.` },
        createdAt: Date.now() - 60_000 + index,
        ...(seed.status === "queued" || seed.id === "bare" ? {} : { worktreeDir }),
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


const problems: string[] = [];
const file = (name: string) => test.info().outputPath(`${name}-after.png`);
const seen = (scenario: string, words: string) => console.log(`[seen] ${scenario}: ${words}`);
const release = m.crewmateStopping();

async function part(
  two: Awaited<ReturnType<typeof harbour>>,
  name: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
    console.log(`[part] ${name}: passed`);
  } catch (error) {
    const why = String(error).replace(/\u001b\[[0-9;]*m/g, "").slice(0, 900);
    problems.push(`${name}: ${why.split("\n")[0]}`);
    console.log(`[part] ${name}: FAILED ${why}`);
    await windowShot(two.page, file(`${name}-stopped`)).catch(() => {});
  } finally {
    two.link.release();
    await two.page.waitForTimeout(2000);
  }
}

/** Every request the window's page hands its main process, by channel, from now on. */
async function requests(view: LaunchedApp) {
  await view.app.evaluate(({ BrowserWindow }) => {
    const kept = globalThis as unknown as { asked?: string[] };
    if (kept.asked) return;
    const asked: string[] = [];
    kept.asked = asked;
    for (const window of BrowserWindow.getAllWindows())
      (window.webContents.session as unknown as NodeJS.EventEmitter).on("-ipc-invoke", (...args: unknown[]) => {
        const channel = args.find((arg) => typeof arg === "string" && arg.startsWith("inf:"));
        if (channel) asked.push(channel as string);
      });
  });
  return () =>
    view.app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked.splice(0));
}

/** Everything the board's live line says from now on, in order. */
async function boardSays(page: Page): Promise<() => Promise<string[]>> {
  const line = boardEntry(page).locator("p.fm-board-live");
  await line.evaluate((element) => {
    const kept = window as unknown as { boardLines: string[]; boardWatch?: MutationObserver };
    kept.boardWatch?.disconnect();
    kept.boardLines = [];
    kept.boardWatch = new MutationObserver(() => kept.boardLines.push(element.textContent ?? ""));
    kept.boardWatch.observe(element, { childList: true, characterData: true, subtree: true });
  });
  return () => line.evaluate(() => (window as unknown as { boardLines: string[] }).boardLines);
}

test("the steps the journey leaves out", async () => {
  test.setTimeout(500_000);
  problems.length = 0;
  const two = await harbour([
    waiting("haul", "Haul the anchor"),
    waiting("stow", "Stow the anchor"),
    held("survey", "Survey the reef"),
    planned("pin", "Chart the harbour"),
    waiting("move", "Sound the channel"),
    planned("again", "Paint the buoy"),
    planned("away", "Coil the lines"),
    { id: "scout", title: "Read the old chart", status: "idle", kind: "question" },
    held("late", "Survey the sound"),
  ]);
  const { home, view, page, link, key } = two;
  const run = (id: string, op: string) =>
    home.page.evaluate(
      ([taskId, move]) => window.infinitary.task.run(taskId as string, move as never),
      [id, op],
    );
  try {
    await openGroup(page, "backlog");
    const asked = await requests(view);

    await part(two, "record-opened-while-a-press-waits", async () => {
      await openRecord(page, key("pin"), "pin");
      await expect(recordPin(page)).toHaveAttribute("data-record-pin", "unpinned");
      await openRecord(page, key("move"), "move");
      await page.waitForTimeout(1500);
      await asked();
      await page.waitForTimeout(1000);
      const quiet = await asked();
      link.hold("to the home");
      await pressInPanel(pin(page, "pin"));
      await expect.poll(() => nowRowGroup(page, key("pin"))).toBe("pinned");
      await page.waitForTimeout(1000);
      const pressed = await asked();
      seen("task-at-press", `asked in the second before the press ${JSON.stringify(quiet)}; from the press to a second after it was drawn ${JSON.stringify(pressed)}`);
      expect(pressed).toContain("inf:task:pin");
      expect(pressed.filter((channel) => channel.startsWith("inf:tasks:"))).toEqual([]);
      await page.evaluate(() => {
        const kept = window as unknown as { pins: string[] };
        kept.pins = [];
        new MutationObserver(() => {
          const now = document.querySelector('[data-task-record="pin"] [data-record-pin]')?.getAttribute("data-record-pin");
          if (now && kept.pins.at(-1) !== now) kept.pins.push(now);
        }).observe(document, { subtree: true, childList: true, attributes: true });
      });
      await pressInPanel(nowRow(page, key("pin")));
      await page.waitForTimeout(1000);
      expect((await detail(home, "pin")).pinnedAt).toBeUndefined();
      link.release();
      await expect(recordPin(page)).toHaveAttribute("data-record-pin", "pinned");
      await expect.poll(async () => (await detail(home, "pin")).pinnedAt).toBeDefined();
      await page.waitForTimeout(1000);
      const pins = await page.evaluate(() => (window as unknown as { pins: string[] }).pins);
      expect(pins).toEqual(["pinned"]);
      seen("task-at-press", "a record opened while the pin waits stays loading until the home answers its read, then reads pinned from its first drawing and never unpinned");
    });

    await part(two, "move-refused", async () => {
      await openBoard(view.app, page);
      await pressInBoard(boardViewTab(page, "board"));
      const tile = boardTile(page, key("haul"));
      const lanes = () => boardEntry(page).locator("[data-board-tile]").evaluateAll((tiles) => tiles.map((one) => `${one.getAttribute("data-board-key")} ${one.getAttribute("data-board-lane")}`));
      await expect(tile).toBeVisible({ timeout: 30_000 }).catch(async (error) => {
        console.log(`[lanes] ${JSON.stringify(await lanes())}`);
        throw error;
      });
      await expect(tile).toHaveAttribute("data-board-lane", "backlog");
      link.hold("from the home");
      expect(await run("haul", "start-task")).toEqual({ ok: true });
      await expect.poll(async () => (await detail(home, "haul")).status, { timeout: 30_000 }).toBe("active");
      const again = await run("haul", "queue-task");
      const why = again.ok ? "" : again.text;
      expect(why).not.toBe("");
      const says = await boardSays(page);
      await dragTile(page, key("haul"), "queued");
      await expect(tile).toHaveAttribute("data-board-lane", "queued");
      link.release();
      await expect(boardEntry(page).locator("[data-board-live]")).toContainText("it has already started.", { timeout: 30_000 });
      await expect(tile).not.toHaveAttribute("data-board-lane", "queued");
      seen("task-at-press", `a refused drag left Queued for ${await tile.getAttribute("data-board-lane")}, and the board says "${await boardEntry(page).locator("[data-board-live]").textContent()}"`);
      await page.waitForTimeout(3000);
      seen("task-at-press", `everything the board said, in order: ${JSON.stringify(await says())}`);
      await expect(boardEntry(page).locator("[data-board-live]")).toContainText("it has already started.");
      seen("task-at-press", `three seconds on, the board still says "${await boardEntry(page).locator("[data-board-live]").textContent()}"`);
      await windowShot(page, file("move-refused"));
    });

    await part(two, "move-refused-before-its-reading", async () => {
      const tile = boardTile(page, key("stow"));
      const said = boardEntry(page).locator("[data-board-live]");
      await expect(tile).toHaveAttribute("data-board-lane", "backlog");
      link.hold("from the home");
      expect(await run("stow", "start-task")).toEqual({ ok: true });
      await expect.poll(async () => (await detail(home, "stow")).status, { timeout: 30_000 }).toBe("active");
      const again = await run("stow", "queue-task");
      const why = again.ok ? "" : again.text;
      expect(why).not.toBe("");
      const says = await boardSays(page);
      await dragTile(page, key("stow"), "queued");
      await expect(tile).toHaveAttribute("data-board-lane", "queued");
      await page.waitForTimeout(1000);
      // The refusal lands; what the window then reads of the board does not.
      link.release();
      link.hold("to the home");
      await expect(said).toContainText("it has already started.", { timeout: 10_000 });
      seen("task-at-press", `the refusal lands first: the tile reads ${await tile.getAttribute("data-board-lane")} and the board says "${await said.textContent()}"`);
      link.release();
      await expect(tile).toHaveAttribute("data-board-lane", "working", { timeout: 30_000 });
      await page.waitForTimeout(3000);
      seen("task-at-press", `everything the board said, in order: ${JSON.stringify(await says())}`);
      await expect(said).toContainText("it has already started.");
      seen("task-at-press", `then its reading: the tile reads ${await tile.getAttribute("data-board-lane")} and the board says "${await said.textContent()}"`);
      await windowShot(page, file("move-refused-then-moved"));
    });

    await part(two, "start-again-refused", async () => {
      const dropped = await home.page.evaluate(() =>
        window.infinitary.task.run("again", "drop-task", { parts: [], waiting: [], underway: [] }),
      );
      expect(dropped).toEqual({ ok: true });
      await expect(nowRow(page, key("again"))).toHaveCount(0);
      const search = page.locator('[data-side-panel="now"]').getByRole("button", { name: "Search tasks" });
      await pressKey(search, "Enter");
      await nowFrame(page).locator("[data-now-query]").fill(key("again"));
      await openRecord(page, key("again"), "again");
      const button = recordBarButton(page, "next");
      await expect(recordBar(page)).toHaveAttribute("data-record-next", "start-again");
      link.hold("from the home");
      expect(await run("again", "start-again")).toEqual({ ok: true });
      const answer = await run("again", "start-again");
      const why = answer.ok ? "" : answer.text;
      expect(why).not.toBe("");
      const words = recordCard(page).getByText(why, { exact: false });
      await expect(words).toHaveCount(0);
      await button.click();
      await expect(button).toHaveAttribute("aria-busy", "true");
      await expect(recordBar(page)).toHaveAttribute("data-record-next", "start-again");
      // The refusal lands; the record's next reading, asked of the home, does not yet.
      link.release();
      link.hold("to the home");
      await expect(words.first()).toBeVisible({ timeout: 10_000 });
      await expect(recordCard(page).locator('[aria-busy="true"]')).toHaveCount(0);
      seen("home-judged-working", `working at the press, then, before its next reading, the record says "${await words.first().textContent()}"; the bar's next step reads ${await recordBar(page).getAttribute("data-record-next", { timeout: 1000 }).catch(() => "gone")}`);
      await windowShot(page, file("start-again-refused"));
      link.release();
      await expect(recordCard(page).getByText("Started again as")).toBeVisible({ timeout: 30_000 });
      seen("home-judged-working", "once its reading lands, the record says which task it was started again as");
      await page.keyboard.press("Escape");
      await nowFrame(page).locator("[data-now-query]").fill("").catch(() => {});
    });

    await part(two, "crew-line-refused", async () => {
      const ask = await home.page.evaluate(
        (words) => window.infinitary.task.steer("scout", words),
        WORDS,
      );
      const why = ask.ok ? "" : ask.text;
      expect(why).not.toBe("");
      await openRecord(page, key("scout"), "scout");
      await pressKey(recordTab(page, "crewmate"), "Enter");
      const crew = crewmateView(page, "scout");
      const field = crewComposer(crew);
      link.hold("to the home");
      await focusOn(field);
      await typeInto(field, WORDS);
      await page.keyboard.press("Enter");
      await expect(crew.locator("[data-crew-sending]")).toHaveCount(1);
      await expect(field).toHaveValue("");
      link.release();
      await expect(crew.locator("[data-crew-refusal]")).toContainText(why, { timeout: 30_000 });
      await expect(field).toHaveValue(WORDS);
      await expect(crew.locator("[data-crew-sending]")).toHaveCount(0);
      seen("crew-steer-stop", `a refused line is back in the box with "${why}"`);
      await regionShot(crew, file("crew-line-refused"));
    });

    await part(two, "stop-on-record-and-row", async () => {
      const crew = await underway(two, "survey");
      link.hold("to the home");
      await crew.locator("[data-crew-stop]").click();
      await expect(crew.locator("[data-crew-stop]")).toHaveText(CREWMATE_WORDS.stopping);
      seen("crew-steer-stop", `on the Crewmate tab ${await crew.getByText(release).count()} places read "${release}"`);
      expect(await crew.getByText(release).count()).toBeGreaterThan(1);
      await windowShot(page, file("stop-on-crewmate-tab"));
      await pressKey(taskTabs(page).strip.locator('[data-task-tab="info"]'), "Enter");
      await expect(recordCard(page)).toContainText(release);
      const row = nowRow(page, key("survey"));
      const drawn = `${await row.textContent()} | ${await row.getAttribute("aria-label")}`;
      seen("crew-steer-stop", `the record's Info tab reads "${release}"; the row reads "${drawn}"`);
      await windowShot(page, file("stop-on-record-and-row"));
      expect(drawn).toContain(release.replace(/[.…]+$/, ""));
      expect((await detail(home, "survey")).activity).toBe("running");
      link.release();
      await expect.poll(async () => (await detail(home, "survey")).activity, { timeout: 30_000 }).not.toBe("running");
      await expect(recordCard(page)).not.toContainText(release, { timeout: 30_000 });
      await expect(row).not.toContainText(release);
    });

    await part(two, "line-before-the-transcript-is-read", async () => {
      const crew = await underway(two, "late");
      await showInfo(page);
      link.hold("from the home");
      await pressKey(recordTab(page, "crewmate"), "Enter");
      const field = crewComposer(crew);
      await focusOn(field);
      await typeInto(field, WORDS);
      await expect(crew.locator("[data-crew-log]")).toBeEmpty();
      await page.keyboard.press("Enter");
      await expect(crew.locator("[data-crew-sending]")).toHaveCount(1);
      await expect(sentWords(crew, "captain")).toHaveText([WORDS]);
      await expect(field).toHaveValue("");
      await regionShot(crew, file("line-before-transcript"));
      link.release();
      await expect(crew.locator("[data-crew-sending]")).toHaveCount(0, { timeout: 30_000 });
      await expect(sentWords(crew, "captain")).toHaveText([WORDS]);
      const steered = (await detail(home, "late")).events.filter((event) => event.kind === "steered");
      expect(steered).toHaveLength(1);
      seen("crew-steer-stop", "a line sent before its transcript was read showed Sending at the press with no transcript, then stood once; the home has it once");
    });

    await part(two, "start-out-of-reach", async () => {
      const before = await detail(home, "away");
      expect(before.startAttempt).toBeUndefined();
      await two.without(async () => {
        await outOfReach(page);
        await openGroup(page, "backlog");
        await pressKey(start(page, "away"), "Enter");
        const line = nowRow(page, key("away")).locator("[data-now-refusal]");
        await expect(line).toContainText(HOME.INFINITARY_DEVICE_NAME);
        expect(await nowRowGroup(page, key("away"))).toBe("backlog");
        seen("out-of-reach", `Start is refused on its row with "${await line.textContent()}"`);
        await regionShot(page.locator('[data-side-panel="now"]'), file("start-out-of-reach"));
      });
      await inReach(page);
      await page.waitForTimeout(3000);
      const after = await detail(two.home, "away");
      expect([after.status, after.startAttempt]).toEqual(["open", undefined]);
      seen("out-of-reach", "after the home returned the work is still open and was never started");
    });
  } finally {
    await two.close();
  }
  expect(problems).toEqual([]);
});

test("the ways of pressing the timed journey leaves out", async () => {
  test.setTimeout(500_000);
  const rounds = [0, 1, 2];
  const two = await harbour(
    [...rounds.map((round) => waiting(`move-${round}`, `Sound leg ${round}`)), ...rounds.flatMap((round) => [
      planned(`start-${round}`, `Chart leg ${round}`),
      planned(`rowpin-${round}`, `Pin leg ${round}`),
      idle(`close-${round}`, `Fold leg ${round}`),
      planned(`drop-${round}`, `Coil leg ${round}`),
      planned(`again-${round}`, `Paint leg ${round}`),
      { id: `resume-${round}`, title: `Mend leg ${round}`, status: "interrupted" as const },
    ])],
    { roundTripMs: 190, loss: 0.02 },
  );
  const { home, view, page, key } = two;
  const times: number[] = [];
  const time = async (
    name: string,
    root: Parameters<typeof drawnAfter>[0],
    drawn: Parameters<typeof drawnAfter>[1],
    press: () => Promise<void>,
  ) => {
    const ms = await drawnAfter(root, drawn, press);
    times.push(ms);
    console.log(`[timed] ${name}: ${ms.toFixed(1)} ms`);
  };
  const shell = page.locator(":root");
  const list = nowFrame(page).locator(":root");
  /** Each long frame of the window and every frame in it from now on, with the scripts that held it. */
  const watch = async () => {
    for (const frame of page.frames())
      await frame
        .evaluate(() => {
          const kept = window as unknown as { long?: string[] };
          if (kept.long) return;
          const long: string[] = [];
          kept.long = long;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries() as unknown as {
              startTime: number; duration: number; renderStart: number; styleAndLayoutStart: number;
              scripts: { duration: number; invoker: string; invokerType: string; sourceFunctionName: string; sourceURL: string; sourceCharPosition: number; forcedStyleAndLayoutDuration: number }[];
            }[])
              long.push(
                `at ${(performance.timeOrigin + entry.startTime).toFixed(0)} for ${entry.duration.toFixed(0)}, render +${(entry.renderStart - entry.startTime).toFixed(0)}, layout +${(entry.styleAndLayoutStart - entry.startTime).toFixed(0)}: ${entry.scripts
                  .map((one) => `${one.duration.toFixed(0)} ms ${one.invokerType} ${one.invoker} ${one.sourceFunctionName} ${one.sourceURL.split("/").at(-1)}:${one.sourceCharPosition} forced ${one.forcedStyleAndLayoutDuration.toFixed(0)}`)
                  .join(" | ")}`,
              );
          }).observe({ type: "long-animation-frame", buffered: false } as PerformanceObserverInit);
        })
        .catch(() => {});
  };
  const frames = async (when: string) => {
    await page.waitForTimeout(400);
    for (const frame of page.frames()) {
      const long = await frame.evaluate(() => (window as unknown as { long?: string[] }).long?.splice(0) ?? []).catch(() => []);
      for (const one of long) console.log(`[long] ${when} · ${frame === page.mainFrame() ? "window" : (frame.name() || frame.url()).slice(-40)} · ${one}`);
    }
  };
  const boardOpen = () => boardEntry(page).isVisible().catch(() => false);
  try {
    await openGroup(page, "backlog");
    for (const round of rounds) {
      const row = (id: string, group: string) => ({
        selector: `[data-now-group="${group}"] [data-now-row="${id}"]`,
      });
      const pinned = `rowpin-${round}`;
      await watch();
      await frames(`before round ${round}`);
      console.log(`[board] open at round ${round}: ${await boardOpen()}`);
      await time("row pin by key", list, row(pinned, "pinned"), () => pressKey(pin(page, pinned), "Enter"));
      const first = `start-${round}`;
      await time("row Start by click", list, { ...row(first, "backlog"), gone: true }, () =>
        pressInPanel(start(page, first)),
      );
      const move = `move-${round}`;
      await frames(`row pin and Start, round ${round}`);
      await openRecord(page, key(move), move);
      await time("record pin by key", shell, { selector: '[data-record-pin="pinned"]' }, () =>
        pressKey(recordPin(page), "Enter"),
      );
      await openTags(page);
      await time("record tag by pointer", shell, { selector: '[role="menuitemcheckbox"][aria-checked="true"]' }, () =>
        tagItem(page).click(),
      );
      await page.keyboard.press("Escape");
      const resume = `resume-${round}`;
      await openRecord(page, key(resume), resume);
      await time("Continue by key", shell, { selector: '[data-record-next="starting"]' }, () =>
        pressKey(recordBarButton(page, "next"), "Enter"),
      );
      const close = `close-${round}`;
      await openRecord(page, key(close), close);
      await recordCard(page).locator("[data-record-close-done]").click();
      await time("Close as done by pointer", shell, { selector: `[data-task-record="${close}"] [data-record-footer]`, gone: true }, () =>
        recordCard(page).locator("[data-record-close-done-confirm]").click(),
      );
      const drop = `drop-${round}`;
      await openRecord(page, key(drop), drop);
      await recordBarButton(page, "end").click();
      await time("Drop by key", shell, { selector: `[data-task-record="${drop}"] [data-record-confirm]`, gone: true }, () =>
        pressKey(recordBarButton(page, "next"), "Enter"),
      );
      const again = `again-${round}`;
      await openRecord(page, key(again), again);
      const dropped = await home.page.evaluate(
        (id) => window.infinitary.task.run(id, "drop-task", { parts: [], waiting: [], underway: [] }),
        again,
      );
      expect(dropped).toEqual({ ok: true });
      await expect(recordBar(page)).toHaveAttribute("data-record-next", "start-again", { timeout: 30_000 });
      await time(
        `Start again by ${round === 1 ? "key" : "pointer"}, to its working mark`,
        shell,
        { selector: `[data-task-record="${again}"] [data-record-footer] [aria-busy="true"]` },
        () => (round === 1 ? pressKey(recordBarButton(page, "next"), "Enter") : recordBarButton(page, "next").click()),
      );
      await expect.poll(async () => (await detail(home, again)).replacedBy).toBeTruthy();
      await openBoard(view.app, page);
      await pressInBoard(boardViewTab(page, "board"));
      const board = boardEntry(page).locator("xpath=ancestor::html");
      const lane = (at: string) => ({ selector: `[data-board-key="${key(move)}"][data-board-lane="${at}"]` });
      await expect.poll(() => laneKeys(page, "backlog")).toContain(key(move));
      await boardMove(page, key(move), "queue");
      await time("queue by key", board, lane("queued"), () => page.keyboard.press("Enter"));
      await expect.poll(async () => (await detail(home, move)).startPolicy).toBe("when-ready");
      await boardMove(page, key(move), "unqueue");
      await time("unqueue by click", board, lane("backlog"), () =>
        pressInBoard(boardMenu(page, key(move)).entry("unqueue")),
      );
    }
    measured("the other way of each press, and Start again, at 190 ms and 2% loss", times, 100);
  } finally {
    await two.close();
  }
});

/** Each step of a row press, in ms after the key: what the panel and the window heard, and every frame both drew. */
test("where a row press spends its time, beside the board and without it", async () => {
  test.setTimeout(400_000);
  const two = await harbour(
    [planned("a", "Tar one"), planned("b", "Tar two"), planned("c", "Tar three"), waiting("d", "Tar four"), planned("e", "Tar five")],
    { roundTripMs: 190, loss: 0 },
  );
  const { view, page, key } = two;
  const list = nowFrame(page).locator(":root");
  const shell = page.locator(":root");
  const tap = (root: Locator, from: string) =>
    root.evaluate((html, name) => {
      const at = html.ownerDocument.defaultView as Window & { tap?: { log: [string, number][]; on: boolean } };
      if (at.tap) return;
      const tap = { log: [] as [string, number][], on: false };
      at.tap = tap;
      const now = () => at.performance.timeOrigin + at.performance.now();
      const note = (what: string, when = now()) => { if (tap.on) tap.log.push([`${name} ${what}`, when]); };
      at.addEventListener("message", (event) => note(`heard ${(event.data as { type?: string } | null)?.type ?? typeof event.data}`), true);
      at.addEventListener("keydown", (event) => { note("KEY", at.performance.timeOrigin + event.timeStamp); note("key handled"); }, true);
      new MutationObserver(() => note("redrew")).observe(html, { subtree: true, childList: true, attributes: true, characterData: true });
      new PerformanceObserver((l) => { for (const e of l.getEntries()) if (tap.on) tap.log.push([`${name} long frame ${e.duration.toFixed(0)}`, at.performance.timeOrigin + e.startTime]); }).observe({ type: "long-animation-frame", buffered: false } as PerformanceObserverInit);
      const tick = () => { note("frame"); at.requestAnimationFrame(tick); };
      at.requestAnimationFrame(tick);
    }, from);
  const listen = (root: Locator, on: boolean) =>
    root.evaluate((html, value) => {
      const { tap } = html.ownerDocument.defaultView as unknown as { tap: { log: [string, number][]; on: boolean } };
      tap.on = value;
      return tap.log.splice(0);
    }, on);
  const cadence = async (root: Locator) =>
    root.evaluate((html) => new Promise<number>((done) => {
      const at = html.ownerDocument.defaultView as Window;
      let n = 0; const begun = at.performance.now();
      const tick = () => (++n === 40 ? done((at.performance.now() - begun) / 40) : at.requestAnimationFrame(tick));
      at.requestAnimationFrame(tick);
    }));
  const group = (id: string, name: string) => ({ selector: `[data-now-group="${name}"] [data-now-row="${id}"]` });
  const press = async (when: string, id: string, to: "pinned" | "backlog") => {
    await listen(list, true); await listen(shell, true);
    const ms = await drawnAfter(list, group(id, to), () => pressKey(pin(page, id), "Enter"));
    await page.waitForTimeout(150);
    const log = [...(await listen(list, false)), ...(await listen(shell, false))].sort((x, y) => x[1] - y[1]);
    const key0 = log.find(([what]) => what === "list KEY")?.[1] ?? 0;
    const said: string[] = [];
    for (const [what, when_] of log) {
      const after = when_ - key0;
      if (after < -120 || after > ms + 60) continue;
      const word = `${what}@${after.toFixed(0)}`;
      if (what.endsWith("redrew") && said.at(-1)?.startsWith(what)) continue;
      said.push(word);
    }
    console.log(`[step] ${when} ${to} ${ms.toFixed(1)} ms: ${said.join(", ")}`);
  };
  try {
    await openGroup(page, "backlog");
    await tap(list, "list"); await tap(shell, "window");
    const pace = async (when: string) => console.log(`[pace] ${when}: a frame each ${(await cadence(list)).toFixed(1)} ms in the panel, ${(await cadence(shell)).toFixed(1)} ms in the window`);
    const four = async (when: string) => {
      for (const id of ["a", "b"]) { await press(when, id, "pinned"); await page.waitForTimeout(700); }
      for (const id of ["a", "b"]) { await press(when, id, "backlog"); await page.waitForTimeout(700); }
    };
    await page.waitForTimeout(3000);
    await pace("nothing beside"); await four("nothing beside");
    await openRecord(page, key("c"), "c");
    await page.waitForTimeout(3000);
    await pace("a record beside"); await four("a record beside");
    await openBoard(view.app, page);
    await pressInBoard(boardViewTab(page, "board"));
    await page.waitForTimeout(3000);
    await pace("the board beside"); await four("the board beside, quiet");
    for (const [at, id] of ["a", "b"].entries()) {
      await boardMove(page, key("d"), at === 0 ? "queue" : "unqueue");
      if (at === 0) await page.keyboard.press("Enter"); else await pressInBoard(boardMenu(page, key("d")).entry("unqueue"));
      await press("the board beside, right after its press", id, "pinned");
      await page.waitForTimeout(1500);
    }
    await pace("the board beside, after");
  } finally {
    await two.close();
  }
});
