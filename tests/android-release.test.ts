import { generateKeyPairSync, verify } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { standInPlay } from "../scripts/android-play-handover.ts";
import {
  bundleFindings,
  commitEdit,
  confirmInternal,
  LISTING_LANGUAGES,
  LISTING_LOCALES,
  listingFindings,
  moveBuild,
  openEdit,
  type PlayCall,
  playCaller,
  playToken,
  resolveRequest,
} from "../scripts/android-release.ts";
import { isPseudoLanguage } from "../src/shared/i18n/languages";
import { CATALOG_LANGUAGES } from "../src/shared/i18n/messages.generated";
import { runJobNames } from "./helpers/ciJobNames";
import { launchMap } from "./helpers/launchMap";
import { LAUNCH_WORDS } from "./helpers/launchWords";
import { jobStarts, loadYamlFile, workflowString } from "./helpers/releaseWorkflows";

// Part android-release of the approved Android plan (docs/android.md, "Releases on Google Play"): only a dispatch on
// main uploads, a rerun never uploads the same version code again, a move needs the build it moves, the bundle Play
// gets is signed and carries its R8 mapping and Baseline Profile, and a move to testers or people needs the captain's yes.
const dispatch = {
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: "45334c2816cc738a8a7f21f3d2c9d85ddeae04af",
  GITHUB_RUN_NUMBER: "7",
  GITHUB_RUN_ATTEMPT: "1",
  ANDROID_VERSION: "0.1.0",
};

describe("an Android release request", () => {
  it("uploads from main with the run number as the version code", () => {
    expect(resolveRequest(dispatch)).toEqual({
      version: "0.1.0",
      version_code: "7",
      source_commit: dispatch.GITHUB_SHA,
      mode: "upload",
    });
    expect(resolveRequest({ ...dispatch, HAND_UPLOAD: "true" }).mode).toBe("hand");
  });

  it("refuses a branch, a rerun, a version with a prefix and a build number on an upload", () => {
    expect(() => resolveRequest({ ...dispatch, GITHUB_REF: "refs/heads/inf/some-branch" })).toThrow(
      "from main",
    );
    expect(() => resolveRequest({ ...dispatch, GITHUB_EVENT_NAME: "push" })).toThrow("from main");
    expect(() => resolveRequest({ ...dispatch, GITHUB_RUN_ATTEMPT: "2" })).toThrow(
      "cannot be rerun",
    );
    expect(() => resolveRequest({ ...dispatch, ANDROID_VERSION: "v0.1.0" })).toThrow();
    expect(() => resolveRequest({ ...dispatch, BUILD: "5" })).toThrow("leave it empty");
  });

  it("moves a named build to the closed test or production, and only a named one", () => {
    expect(
      resolveRequest({ ...dispatch, MOVE: "closed", BUILD: "5", GITHUB_RUN_ATTEMPT: "2" }),
    ).toEqual({
      version: "0.1.0",
      version_code: "5",
      source_commit: dispatch.GITHUB_SHA,
      mode: "closed",
    });
    expect(resolveRequest({ ...dispatch, MOVE: "production", BUILD: "5" }).mode).toBe("production");
    expect(() => resolveRequest({ ...dispatch, MOVE: "closed" })).toThrow("Name the version code");
    expect(() => resolveRequest({ ...dispatch, MOVE: "beta", BUILD: "5" })).toThrow(
      "closed or production",
    );
    expect(() =>
      resolveRequest({ ...dispatch, MOVE: "closed", BUILD: "5", HAND_UPLOAD: "true" }),
    ).toThrow();
  });
});

// Formal verification, a bounded check: every request below, run on resolveRequest itself. The rule, from the plan
// and docs/android.md: a request resolves only when it is a dispatch on main, and then an upload only on its first
// attempt and without a build number, and a move only to the closed test or production, naming a valid build, with
// no hand upload.
describe("which Android release requests resolve", () => {
  const events = ["workflow_dispatch", "push", "pull_request", "workflow_run"];
  const refs = [
    "refs/heads/main",
    "refs/heads/inf/a-branch",
    "refs/heads/main-copy",
    "refs/tags/v1.0.0",
    "refs/pull/1/merge",
  ];
  const attempts = ["1", "2", "3"];
  const moves = ["none", "closed", "production", "beta", ""];
  const builds = ["", "5", "0", "05", "abc", "2100000001"];
  const hands = ["false", "true"];

  it("resolves exactly the requests the rule allows, across every combination of these inputs", () => {
    let cases = 0;
    for (const event of events)
      for (const ref of refs)
        for (const attempt of attempts)
          for (const move of moves)
            for (const build of builds)
              for (const hand of hands) {
                cases++;
                const fromMain = event === "workflow_dispatch" && ref === "refs/heads/main";
                const validBuild = /^[1-9]\d*$/.test(build) && Number(build) <= 2_100_000_000;
                const allowed =
                  fromMain &&
                  (move === "none"
                    ? attempt === "1" && build === ""
                    : (move === "closed" || move === "production") &&
                      validBuild &&
                      hand === "false");
                const env = {
                  ...dispatch,
                  GITHUB_EVENT_NAME: event,
                  GITHUB_REF: ref,
                  GITHUB_RUN_ATTEMPT: attempt,
                  MOVE: move,
                  BUILD: build,
                  HAND_UPLOAD: hand,
                };
                const label = JSON.stringify({ event, ref, attempt, move, build, hand });
                if (!allowed) {
                  expect(() => resolveRequest(env), label).toThrow();
                  continue;
                }
                const mode = move === "none" ? (hand === "true" ? "hand" : "upload") : move;
                expect(resolveRequest(env), label).toEqual({
                  version: "0.1.0",
                  version_code: move === "none" ? dispatch.GITHUB_RUN_NUMBER : build,
                  source_commit: dispatch.GITHUB_SHA,
                  mode,
                });
              }
    expect(cases).toBe(
      events.length * refs.length * attempts.length * moves.length * builds.length * hands.length,
    );
  });
});

describe("the bundle Play gets", () => {
  // The entries AGP writes into a release bundle, as `unzip -Z1` lists them for this app's bundleRelease.
  const entries = [
    "BUNDLE-METADATA/com.android.tools.build.profiles/baseline.prof",
    "BUNDLE-METADATA/com.android.tools.build.profiles/baseline.profm",
    "BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map",
    "BUNDLE-METADATA/com.android.tools/r8.json",
    "base/manifest/AndroidManifest.xml",
    "base/dex/classes.dex",
    "META-INF/UPLOAD.SF",
    "META-INF/UPLOAD.RSA",
    "META-INF/MANIFEST.MF",
  ];
  const signed = "jar verified.\n";
  const unsigned = "jar is unsigned.\n";

  it("passes a signed bundle with its R8 mapping and Baseline Profile", () => {
    expect(bundleFindings(entries, signed)).toEqual([]);
  });

  it("refuses an unsigned bundle, one without the R8 mapping and one without a Baseline Profile", () => {
    expect(bundleFindings(entries, unsigned)).toEqual([
      "The bundle is not signed with an upload key that jarsigner verifies.",
    ]);
    expect(
      bundleFindings(
        entries.filter((entry) => !entry.endsWith("proguard.map")),
        signed,
      ),
    ).toEqual(["The bundle carries no R8 mapping, which Play needs to read its crash reports."]);
    expect(
      bundleFindings(
        entries.filter((entry) => !entry.endsWith("baseline.prof")),
        signed,
      ),
    ).toEqual(["The bundle carries no Baseline Profile."]);
  });
});

describe("the Play listing under packaging/play-store", () => {
  it("has every catalog language within Play's limits and its pictures at Play's sizes", () => {
    expect(listingFindings("packaging/play-store", { forMove: false })).toEqual([]);
    // Play's locale codes (support.google.com/googleplay/android-developer/answer/9844778): a catalog
    // language missing here fails until the listing gains its folder.
    const playCode: Record<string, string> = {
      en: "en-US",
      ar: "ar",
      cs: "cs-CZ",
      de: "de-DE",
      es: "es-ES",
      fr: "fr-FR",
      ja: "ja-JP",
      ko: "ko-KR",
      pl: "pl-PL",
      "pt-BR": "pt-BR",
      ru: "ru-RU",
      vi: "vi",
      "zh-Hans": "zh-CN",
      "zh-Hant": "zh-TW",
    };
    expect([...LISTING_LOCALES].sort()).toEqual(
      CATALOG_LANGUAGES.filter((tag) => !isPseudoLanguage(tag))
        .map((tag) => playCode[tag] ?? `no Play code for ${tag}`)
        .sort(),
    );
  });

  it("refuses a move when the built-in sample pictures have not been captured", () => {
    const findings = listingFindings("packaging/play-store", { forMove: true });
    expect(findings.filter((line) => line.includes("phone-screenshots"))).toEqual(
      LISTING_LOCALES.map((locale) => `${locale} has 0 phone-screenshots; the listing needs 8.`),
    );
    expect(findings.filter((line) => line.includes("foldable-screenshots"))).toEqual(
      LISTING_LOCALES.map((locale) => `${locale} has 0 foldable-screenshots; the listing needs 3.`),
    );
    expect(findings.filter((line) => line.includes("ten-inch-screenshots"))).toEqual(
      LISTING_LOCALES.map((locale) => `${locale} has 0 ten-inch-screenshots; the listing needs 4.`),
    );
  });

  it("counts characters as people see them and refuses words past Play's limit", () => {
    const root = mkdtempSync(join(tmpdir(), "play-listing-"));
    try {
      cpSync("packaging/play-store", root, { recursive: true });
      // The Play limit is in characters, not bytes. Check each field in each locale at and just over its limit.
      for (const locale of LISTING_LOCALES) {
        for (const [file, limit] of [
          ["title.txt", 30],
          ["short-description.txt", 80],
          ["full-description.txt", 4000],
        ] as const) {
          const path = join(root, "listings", locale, file);
          const original = readFileSync(path);
          const letter = locale === "ja-JP" ? "あ" : "a";
          writeFileSync(path, letter.repeat(limit));
          expect(listingFindings(root, { forMove: false })).toEqual([]);
          writeFileSync(path, letter.repeat(limit + 1));
          expect(listingFindings(root, { forMove: false })).toEqual([
            `${locale}'s ${file} has ${limit + 1} characters; Play takes 1 to ${limit}.`,
          ]);
          writeFileSync(path, original);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// The approved plan of the new listing: Google features listings whose phone pictures are 9:16 and whose tablet
// pictures are 16:9, its words above them name no price, and each language shows the app working in that language.
describe("the Play listing's pictures", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const copy = () => {
    const root = mkdtempSync(join(tmpdir(), "play-pictures-"));
    roots.push(root);
    cpSync("packaging/play-store", root, { recursive: true });
    return root;
  };
  /** The feature graphic, a real opaque PNG, saying another size in its header. */
  const sized = (root: string, folder: string, width: number, height: number) => {
    const graphics = join(root, "listings", "en-US", "graphics");
    const [feature] = readdirSync(join(graphics, "feature-graphic"));
    const png = readFileSync(join(graphics, "feature-graphic", feature ?? ""));
    png.writeUInt32BE(width, 16);
    png.writeUInt32BE(height, 20);
    mkdirSync(join(graphics, folder), { recursive: true });
    const path = join(graphics, folder, "01-hero.png");
    writeFileSync(path, png);
    return path;
  };

  it("take only the shapes Google features on a phone and on a tablet", () => {
    const root = copy();
    sized(root, "phone-screenshots", 1080, 1920);
    sized(root, "ten-inch-screenshots", 2560, 1440);
    expect(listingFindings(root, { forMove: false })).toEqual([]);
    // The sizes the first listing's pictures had.
    const phone = sized(root, "phone-screenshots", 1080, 2400);
    const tablet = sized(root, "ten-inch-screenshots", 2560, 1600);
    expect(listingFindings(root, { forMove: false })).toEqual([
      `${phone}: 1080 by 2400; use 1080 by 1920 without alpha.`,
      `${tablet}: 2560 by 1600; use 2560 by 1440 without alpha.`,
    ]);
  });

  it("name no price above a screen, and have every line in every language", () => {
    const root = copy();
    const path = join(root, "headlines.json");
    const words = JSON.parse(readFileSync(path, "utf8"));
    words["en-US"].close.headline = "Free and open source.";
    words["ja-JP"].deck.no = "";
    writeFileSync(path, JSON.stringify(words));
    expect(listingFindings(root, { forMove: false })).toEqual([
      "ja-JP's deck picture is missing its No line.",
      'The close picture says "Free"; Play takes no price or promotion in a picture.',
    ]);
  });

  it("show the made-up work and its map in every language of the listing", () => {
    const map = readFileSync("tests/fixtures/app-store/launch/map-data.json", "utf8");
    const states = LISTING_LANGUAGES.map(([, , language]) => {
      const words = LAUNCH_WORDS[language];
      if (!words) return `${language} has no words`;
      return JSON.parse(launchMap(map, words.map)).maps[""].machines[0].states[4];
    });
    // The map's fifth state, one word a language, so a language left in English or missing shows as itself.
    expect(states).toEqual([
      "return asked",
      "طُلب الإرجاع",
      "žádost o vrácení",
      "Rückgabe angefragt",
      "devolución pedida",
      "retour demandé",
      "返品希望",
      "반품 요청됨",
      "prośba o zwrot",
      "devolução pedida",
      "запрошен возврат",
      "yêu cầu trả",
      "已申请退货",
      "已申請退貨",
    ]);
  });
});

describe("the Play pictures the listing check reads", () => {
  type Step = { if?: string; uses?: string; with?: Record<string, string> };
  const { jobs } = loadYamlFile(".github/workflows/android-play-pictures.yml") as {
    jobs: Record<
      string,
      { strategy?: { matrix?: { profile?: string[]; share?: number[] } }; steps?: Step[] }
    >;
  };

  // Run 51188043611: medium_tablet's first capture failed and its rerun passed, and the listing check read the failed
  // attempt's 72 pictures instead of the rerun's 104. download-artifact keeps one archive of each name, the highest
  // id, and GitHub's ids do not follow upload order, so only a capture that passed may keep a name the listing reads.
  it("reads each profile's capture that passed, never a failed attempt's partial pictures", () => {
    const uploads = (jobs.capture?.steps ?? []).filter((step) =>
      step.uses?.startsWith("actions/upload-artifact@"),
    );
    type Leg = { profile: string; share: number };
    const kept = (matrix: Leg, attempt: number, failed: boolean) => {
      const contexts = { matrix, github: { run_attempt: String(attempt) } };
      const status = { success: !failed, failure: failed, always: true, cancelled: false };
      return uploads
        .filter((step) => jobStarts(step.if ?? "true", contexts, status))
        .map((step) => workflowString(step.with?.name ?? "", contexts));
    };
    const pattern =
      jobs.listing?.steps?.find((step) => step.uses?.startsWith("actions/download-artifact@"))?.with
        ?.pattern ?? "";
    const { profile: profiles = [], share: shares = [] } = jobs.capture?.strategy?.matrix ?? {};
    const legs = profiles.flatMap((profile) => shares.map((share) => ({ profile, share })));
    const rerun = legs.find((leg) => leg.profile === "medium_tablet");
    if (!rerun) throw new Error("No job captures the tablet");

    const passed = legs.map((leg) => kept(leg, leg === rerun ? 2 : 1, false));
    expect(passed).toEqual(legs.map(({ profile }) => [expect.stringContaining(profile)]));
    // Two jobs that kept one name would leave the listing with one job's languages alone.
    expect(new Set(passed.flat()).size).toBe(legs.length);
    const run = [...kept(rerun, 1, true), ...passed.flat()];
    expect(run.filter((name) => matchesGlob(name, pattern))).toEqual(passed.flat());
  });
});

describe("Play's tracks", () => {
  const API = "/androidpublisher/v3/applications/com.getinfinitary.app";
  const LISTING = "/listings/en-US";
  type Play = ReturnType<typeof standInPlay>;

  // The release script's own caller on the Play handover check's stand-in, recording each request it makes.
  function play(
    internal: object[] = [{ name: "0.1.0", versionCodes: ["7"], status: "completed" }],
  ) {
    const standIn = standInPlay({ internal });
    const requests: string[] = [];
    const call: PlayCall = playCaller("token", (async (url: string, init?: RequestInit) => {
      const { pathname: path, search, searchParams: query } = new URL(url);
      const method = init?.method ?? "GET";
      requests.push(`${method} ${path.replace(API, "")}${search}`);
      const reply = standIn.answer({ method, path, query }, String(init?.body ?? ""));
      const { status, json } = reply ?? { status: 404, json: {} };
      return new Response(status === 204 ? null : JSON.stringify(json), { status });
    }) as typeof fetch);
    return { standIn, call, requests };
  }
  /** An open edit holding one change, as Gradle Play Publisher leaves it for the script; its own calls go unrecorded. */
  function publisherEdit(standIn: Play, path: string, change: object): string {
    const query = new URLSearchParams();
    standIn.answer({ method: "POST", path: `${API}/edits`, query }, "{}");
    const id = standIn.openEdit();
    if (!id) throw new Error("The stand-in Play opened no edit.");
    standIn.answer(
      { method: "PUT", path: `${API}/edits/${id}${path}`, query },
      JSON.stringify(change),
    );
    return id;
  }

  it("confirms a build on the internal track and never commits the read's edit", async () => {
    const { call, requests } = play();
    await expect(confirmInternal(call, "7")).resolves.toBe(
      "Play's internal track holds version code 7 (0.1.0), completed.",
    );
    expect(requests).toEqual([
      "POST /edits",
      "GET /edits/handover-1/tracks/internal",
      "DELETE /edits/handover-1",
    ]);
    await expect(confirmInternal(play([]).call, "7")).rejects.toThrow(
      "holds no release with version code 7",
    );
    const draft = play([{ versionCodes: ["7"], status: "draft" }]);
    await expect(confirmInternal(draft.call, "7")).rejects.toThrow("is draft, not completed");
  });

  it("moves an internal build to Play's closed track in one committed edit with the listing", async () => {
    const { standIn, call, requests } = play();
    const edit = publisherEdit(standIn, LISTING, { title: "Infinitary" });
    await expect(moveBuild(call, edit, "closed", "7", "0.1.0")).resolves.toContain(
      "version code 7 (0.1.0) on its alpha track together",
    );
    expect(requests).toEqual([
      "GET /edits/handover-1/tracks/internal",
      "PUT /edits/handover-1/tracks/alpha",
      "POST /edits/handover-1:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW",
    ]);
    const release = { name: "0.1.0", versionCodes: ["7"], status: "completed" };
    expect(standIn.committed()).toEqual({
      listings: { "en-US": { title: "Infinitary" } },
      tracks: { internal: [release], alpha: [release] },
    });
  });

  it("moves no build the internal track lacks, and deletes the edit with its listing", async () => {
    const { standIn, call, requests } = play();
    const edit = publisherEdit(standIn, LISTING, { title: "Infinitary" });
    await expect(moveBuild(call, edit, "production", "8", "0.1.0")).rejects.toThrow(
      "only a build testers already had moves",
    );
    expect(requests).toEqual(["GET /edits/handover-1/tracks/internal", "DELETE /edits/handover-1"]);
    expect(standIn.committed().listings).toEqual({});
  });

  // Every Play commit, the upload's and a move's with its listing, asks Play to refuse while Google reviews earlier
  // changes, instead of Play's default of canceling that review (the Android release's Play commits rule, after the
  // first public release's review was at risk from an internal upload).
  describe("a commit while Google reviews", () => {
    // Play's HTTP answers through playCaller, each answer in turn, recording each request.
    function playAnswering(...answers: { status: number; body?: unknown }[]) {
      const requests: string[] = [];
      const request = (async (url: string | URL | Request, init?: RequestInit) => {
        requests.push(
          `${init?.method} ${String(url).replace(/^.*\/applications\/com\.getinfinitary\.app/, "")}`,
        );
        const { status, body } = answers.shift() ?? { status: 200 };
        return new Response(status === 204 ? null : JSON.stringify(body ?? {}), { status });
      }) as typeof fetch;
      return { call: playCaller("token", request), requests };
    }
    const inReview =
      "You already have changes in review. Cancel this review or wait for it to complete before you try again.";

    it("stops with the reason and deletes the edit when Google is reviewing, without canceling the review", async () => {
      const { standIn, call, requests } = play();
      standIn.startReview("a production release");
      const edit = publisherEdit(standIn, "/tracks/internal", { releases: [] });
      const refusal = commitEdit(call, edit, "the upload");
      await expect(refusal).rejects.toThrow(
        `Play did not commit the upload, and kept nothing of it. Play answered HTTP 400 to POST /edits/handover-1:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW: ${inReview}`,
      );
      await expect(refusal).rejects.toThrow("start a new request once it decides");
      expect(requests).toEqual([
        "POST /edits/handover-1:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW",
        "DELETE /edits/handover-1",
      ]);
      expect(standIn.inReview()).toBe("a production release");
    });

    it("keeps the review rule when Play asks for the changes to wait for Send for review", async () => {
      // The refusal Gradle Play Publisher retried on (its CommitResponse.failedToSendForReview).
      const { call, requests } = playAnswering({
        status: 400,
        body: {
          error: {
            code: 400,
            message:
              "Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true.",
          },
        },
      });
      await expect(commitEdit(call, "edit-9", "the upload")).resolves.toBeUndefined();
      expect(requests).toEqual([
        "POST /edits/edit-9:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW",
        "POST /edits/edit-9:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW&changesNotSentForReview=true",
      ]);
    });

    it("stops a move while Google reviews, and keeps nothing of it", async () => {
      const { standIn, call, requests } = play();
      standIn.startReview("a production release");
      const before = structuredClone(standIn.committed());
      const edit = publisherEdit(standIn, LISTING, { title: "Infinitary" });
      await expect(moveBuild(call, edit, "production", "7", "0.1.0")).rejects.toThrow(
        "Play did not commit the listing and the move of version code 7 to the production track",
      );
      expect(requests.slice(-2)).toEqual([
        "POST /edits/handover-1:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW",
        "DELETE /edits/handover-1",
      ]);
      expect(standIn.committed()).toEqual(before);
    });

    // Formal verification, a bounded check: every order of four events, run on the script's own move and commit. The
    // rule, from the ask that a move is never refused because of the listing its own run sent: a request made while
    // Google reviews nothing is committed whole, a move's listing and build together; one made during a review is
    // refused, keeps nothing and leaves that review running.
    it("commits a request whole or leaves Google's review alone, in every order of uploads, moves and reviews", async () => {
      const events = ["upload", "closed", "production", "decide", "console"] as const;
      let orders: (typeof events)[number][][] = [[]];
      for (let step = 0; step < 4; step++) {
        orders = orders.flatMap((order) => events.map((event) => [...order, event]));
      }
      const release = (code: number) => [
        { name: "0.1.0", versionCodes: [String(code)], status: "completed" },
      ];
      for (const order of orders) {
        const { standIn, call } = play(release(7));
        // What Play should hold: each accepted request's change and no other's.
        const held = { listings: {} as object, tracks: { internal: release(7) } };
        let build = 7;
        let reviewing: string | undefined;
        for (const [step, event] of order.entries()) {
          const label = `${order.join(", ")}: step ${step + 1}`;
          if (event === "decide") {
            standIn.decide();
            reviewing = undefined;
            continue;
          }
          if (event === "console") {
            reviewing = `a change in Play Console at step ${step + 1}`;
            standIn.startReview(reviewing);
            continue;
          }
          const listing = { title: `Listing ${step + 1}` };
          const uploaded = 8 + step;
          const edit =
            event === "upload"
              ? publisherEdit(standIn, "/tracks/internal", { releases: release(uploaded) })
              : publisherEdit(standIn, LISTING, listing);
          const sent =
            event === "upload"
              ? commitEdit(call, edit, "the upload")
              : moveBuild(call, edit, event, String(build), "0.1.0");
          if (reviewing) {
            await expect(sent, label).rejects.toThrow("start a new request once it decides");
          } else {
            await sent;
            reviewing = edit;
            if (event === "upload") {
              build = uploaded;
              held.tracks.internal = release(build);
            } else {
              held.listings = { "en-US": listing };
              const track = event === "closed" ? "alpha" : "production";
              held.tracks = { ...held.tracks, [track]: release(build) };
            }
          }
          expect(standIn.committed(), label).toEqual(held);
          expect([standIn.inReview(), standIn.canceled, standIn.openEdit()], label).toEqual([
            reviewing,
            [],
            undefined,
          ]);
        }
      }
    });

    it("reads the edit Gradle Play Publisher left open, and refuses when it left none", () => {
      const folder = mkdtempSync(join(tmpdir(), "play-edit-"));
      try {
        const file = join(folder, "com.getinfinitary.app.txt");
        expect(() => openEdit(file)).toThrow(
          `Gradle Play Publisher left no open edit in ${file}, so nothing was committed`,
        );
        writeFileSync(file, "06461375385463316512\n");
        expect(openEdit(file)).toBe("06461375385463316512");
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    });
  });

  it("asks Google for a token with a signed assertion for the Android Publisher scope", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const credentials = JSON.stringify({
      type: "service_account",
      client_email: "play-release@infinitary.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
      token_uri: "https://oauth2.googleapis.com/token",
    });
    let assertion = "";
    const request = (async (_url: string, init: RequestInit) => {
      assertion = new URLSearchParams(String(init.body)).get("assertion") ?? "";
      return new Response(JSON.stringify({ access_token: "ya29.token", expires_in: 3599 }), {
        status: 200,
      });
    }) as typeof fetch;
    await expect(playToken(credentials, request, () => 1_796_700_000_000)).resolves.toBe(
      "ya29.token",
    );
    const [header = "", claims = "", signature = ""] = assertion.split(".");
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${claims}`),
        publicKey,
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
      iss: "play-release@infinitary.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/androidpublisher",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_796_700_000,
      exp: 1_796_700_600,
    });
    await expect(playToken("not json", request)).rejects.toThrow(
      "not a service account's JSON key",
    );
  });
});

describe("android-release.yml", () => {
  type Job = {
    environment?: string;
    permissions?: Record<string, string>;
    steps?: { name?: string; run?: string }[];
  };
  const { jobs } = loadYamlFile(".github/workflows/android-release.yml") as {
    jobs: Record<string, Job>;
  };

  it("keeps Play's credentials and the upload key in jobs of the main-only android-release environment", () => {
    const holding = Object.entries(jobs)
      .filter(([, job]) => /secrets\./.test(JSON.stringify(job)))
      .map(([id, job]) => [id, job.environment]);
    expect(holding).toEqual([
      ["bundle", "android-release"],
      ["upload", "android-release"],
      ["internal", "android-release"],
      ["move", "android-release"],
    ]);
  });

  // Re-run failed jobs keeps the resolve job's outputs and never runs it again, so the bundle job must refuse
  // a rerun itself before the upload key exists, and the upload job, which a rerun of a failed launch reruns, before
  // it reads Play's credentials.
  it.each([
    ["bundle", "ANDROID_UPLOAD_KEYSTORE"],
    ["upload", "PLAY_SERVICE_ACCOUNT_JSON"],
  ])("refuses an upload rerun inside the %s job before it reads %s", (id, secret) => {
    const steps = jobs[id]?.steps ?? [];
    const refusal = steps.findIndex((step) => /android-release\.ts resolve\b/.test(step.run ?? ""));
    const reads = steps.findIndex((step) =>
      new RegExp(`secrets\\.${secret}\\b`).test(JSON.stringify(step)),
    );
    expect(refusal).toBeGreaterThanOrEqual(0);
    expect(reads).toBeGreaterThan(refusal);
  });

  // The release launch check runs on the bundle Play gets, and the upload waits for it (docs/android.md, "Releases on
  // Google Play"; the release review of build 15, which died at its start on every phone).
  it("uploads only after the launch check passed on the same kept bundle, in a launch job that holds no secret", () => {
    const shown = (launch: string) =>
      runJobNames("android-release.yml", {
        github: { event_name: "workflow_dispatch", ref: "refs/heads/main" },
        inputs: { version: "0.2.2", move: "none", hand_upload: false },
        needs: {
          resolve: {
            result: "success",
            outputs: {
              mode: "upload",
              version: "0.2.2",
              version_code: "16",
              source_commit: dispatch.GITHUB_SHA,
            },
          },
          lane: { result: "success" },
          bundle: { result: "success" },
          launch: { result: launch },
        },
      });
    const upload = "Requested Play upload · Upload the bundle to Play's internal track";
    expect(shown("success")).toContain(
      "Requested Play upload · Release bundle launch / Requested Play upload · Launch the release bundle (emulator)",
    );
    expect(shown("success")).not.toContain(
      "Requested Play upload · Release bundle launch / Requested Play upload · Build the release bundle (Linux)",
    );
    expect(shown("success")).toContain(upload);
    expect(shown("failure")).not.toContain(upload);

    type Step = { uses?: string; with?: Record<string, string>; run?: string };
    const all = jobs as Record<string, { with?: Record<string, string>; steps?: Step[] }>;
    const kept = all.bundle?.steps?.find((step) =>
      step.uses?.startsWith("actions/upload-artifact@"),
    )?.with?.name;
    const fetched = all.upload?.steps?.find((step) =>
      step.uses?.startsWith("actions/download-artifact@"),
    )?.with;
    expect(kept).toMatch(/^android-bundle-/);
    expect(all.launch?.with?.bundle).toBe(kept);
    expect(fetched?.name).toBe(kept);
    expect(
      all.upload?.steps?.find((step) => /publishReleaseBundle/.test(step.run ?? ""))?.run,
    ).toContain(`--artifact-dir ${fetched?.path?.replace(/^android\//, "")}`);
    expect(JSON.stringify(all.launch)).not.toMatch(/secrets\./);
  });

  // Gradle Play Publisher leaves its edit open, so each job that publishes through it commits right after, once: Play
  // would refuse a second commit while it reviews the first.
  it.each([
    ["upload", "publishReleaseBundle", "commit upload"],
    ["move", "publishListing", "move"],
  ])(
    "commits the %s job's %s edit in the next step, with Play's credentials",
    (id, task, command) => {
      const steps = (jobs[id]?.steps ?? []) as { run?: string; env?: Record<string, string> }[];
      const publish = steps.findIndex((step) => step.run?.includes(`:app:${task}`));
      const next = steps[publish + 1];
      expect(publish).toBeGreaterThanOrEqual(0);
      expect(next?.run).toBe(`node scripts/android-release.ts ${command}`);
      // A step reads its job's env beneath its own.
      const env = { ...(jobs[id] as { env?: Record<string, string> }).env, ...next?.env };
      expect(env.ANDROID_PUBLISHER_CREDENTIALS).toContain("secrets.PLAY_SERVICE_ACCOUNT_JSON");
      expect(
        steps.filter((step) => /android-release\.ts (commit|move)\b/.test(step.run ?? "")),
      ).toEqual([next]);
    },
  );

  it("lets only the tag job's token write", () => {
    const writing = Object.entries(jobs)
      .filter(([, job]) => job.permissions?.contents === "write")
      .map(([id]) => id);
    expect(writing).toEqual(["tag"]);
  });
});
