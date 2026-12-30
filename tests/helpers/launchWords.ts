import { en } from "./launchWords/en";

/** What the launch pictures' made-up work says (tests/helpers/phoneLaunchWorld.ts), in one language. */
export type LaunchWords = {
  /** The person's ask on Home, and the first mate's line under it. */
  ask: string;
  reply: string;
  /** The later ask that moves some of the crew to the other computers, and its line. */
  moveAsk: string;
  moveReply: string;
  /** The eight launch tasks. */
  crew: Record<
    "landing" | "email" | "social" | "press" | "demo" | "faq" | "listing" | "support",
    string
  >;
  /** What the social posts' crewmate is doing now. */
  socialNow: string;
  plan: {
    task: string;
    title: string;
    lead: string;
    picture: string;
    steps: readonly (readonly [head: string, line: string])[];
    question: string;
    friday: string;
    saturday: string;
    defer: string;
    approve: string;
  };
  hero: {
    task: string;
    title: string;
    lead: string;
    question: string;
    knight: string;
    mage: string;
    notNow: string;
    use: string;
  };
  refund: { task: string; title: string; lead: string; no: string; yes: string };
  returns: {
    task: string;
    title: string;
    why: string;
    whyText: string;
    changed: string;
    changes: readonly string[];
    before: string;
    beforeText: string;
    beforePicture: string;
    after: string;
    afterText: string;
    afterPicture: string;
    map: string;
    risks: Record<
      "blast" | "behavior" | "undo" | "evidence" | "sensitivity" | "novelty" | "deps",
      string
    >;
    discard: string;
    merge: string;
  };
  sales: {
    task: string;
    title: string;
    change: (percent: string) => string;
    lead: string;
    picture: (last: string, before: string) => string;
    lastWeek: (sum: string) => string;
    weekBefore: (sum: string) => string;
    orders: string;
    customers: string;
    bestSeller: string;
    plant: string;
    sold: string;
  };
  runs: {
    title: string;
    miles: string;
    total: string;
    week: string;
    runs: readonly (readonly [title: string, when: string])[];
  };
};

/** The launch pictures' words by catalog language. */
export const LAUNCH_WORDS: Record<string, LaunchWords> = { en };
