import { describe, expect, it } from "vitest";
import type { ActiveUniverse } from "@/db/active-set";
import { EXTERNAL_REQUEST_CONFIG, JOB_CONFIG } from "@/lib/config";
import { medianTailDetailsMinutes, medianTailDetailsMinutesByLane, planPollRun, type PollLimits, tailLane } from "./poll";

const now = new Date("2026-10-20T14:07:00Z");

function minutesAgo(minutes: number): Date {
  return new Date(now.getTime() - minutes * 60_000);
}

const young = new Date("2026-10-10T00:00:00Z");
const established = new Date("2025-01-01T00:00:00Z");

// Active games arrive highest priority first, as selectActiveUniverses returns them. A game's latest details request
// is its details time unless a later request went unanswered. Games are young, and missing from the census, unless a test
// says otherwise.
function game(
  universeId: number,
  priority: number,
  lastDetailsAt: Date | null,
  lastDetailsRequestAt: Date | null = lastDetailsAt,
  robloxCreatedAt: Date = young,
): ActiveUniverse {
  return { universeId, priority, robloxCreatedAt, inCensus: false, lastDetailsAt, lastDetailsRequestAt };
}

function inCensus(item: ActiveUniverse): ActiveUniverse {
  return { ...item, inCensus: true };
}

// A young tail game is due every 30 minutes, a quiet one (below 50 CCU) every 2 hours and an established one every 4
// hours.
const lanes = { youngMaximumAgeDays: 90, quietBelowCcu: 50 };

// A run requests the hot set and `tailUniverses` more games. Runs start every 10 minutes, so a game due once an hour is
// requested by one run of six.
function limits(hotUniverses: number, tailUniverses: number): PollLimits {
  return {
    hotUniverses,
    universesPerRun: hotUniverses + tailUniverses,
    intervalMinutes: 10,
    censusHotRefreshMinutes: 60,
    ...lanes,
    tailRefreshMinutes: { young: 30, quiet: 120, established: 240 },
  };
}

function ids(games: readonly { universeId: number }[]): number[] {
  return games.map((item) => item.universeId);
}

describe("planPollRun", () => {
  const active = [
    game(1, 900, minutesAgo(0)),
    game(2, 800, minutesAgo(0)),
    game(3, 700, minutesAgo(30)),
    game(4, 600, minutesAgo(50)),
    game(5, 500, null),
    game(6, 400, minutesAgo(10)),
    game(7, 300, minutesAgo(50)),
  ];

  it("requests the hot set first, in priority order, even when its details are the freshest", () => {
    const plan = planPollRun(active, limits(2, 2), now);
    expect(ids(plan.hot)).toEqual([1, 2]);
    expect(ids(plan.requested).slice(0, 2)).toEqual([1, 2]);
  });

  it("requests the tail games whose details are the oldest, never-detailed games first, lowest universe id on a tie", () => {
    const plan = planPollRun(active, limits(2, 4), now);
    expect(ids(plan.tail)).toEqual([3, 4, 5, 6, 7]);
    expect(ids(plan.tailRequested)).toEqual([5, 4, 7, 3]);
    expect(ids(plan.requested)).toEqual([1, 2, 5, 4, 7, 3]);
  });

  it("orders the tail on the latest details request, so a game Roblox did not answer waits behind the others", () => {
    // Game 4 was requested 5 minutes ago and not answered: its details are 26 days old, but it is due after game 6.
    // Game 5 was requested once and never answered: it no longer heads the tail.
    const plan = planPollRun(
      [
        game(1, 900, minutesAgo(0)),
        game(3, 700, minutesAgo(30)),
        game(4, 600, minutesAgo(26 * 24 * 60), minutesAgo(5)),
        game(5, 500, null, minutesAgo(20)),
        game(6, 400, minutesAgo(10)),
      ],
      limits(1, 4),
      now,
    );
    expect(ids(plan.tailRequested)).toEqual([3, 5, 6, 4]);
  });

  it("caps the tail games requested per run", () => {
    const plan = planPollRun(active, limits(2, 2), now);
    expect(plan.tail).toHaveLength(5);
    expect(ids(plan.tailRequested)).toEqual([5, 4]);
    expect(ids(plan.requested)).toEqual([1, 2, 5, 4]);
  });

  it("requests the whole tail when it fits the cap", () => {
    const plan = planPollRun(active, limits(5, 10), now);
    expect(ids(plan.requested)).toEqual([1, 2, 3, 4, 5, 7, 6]);
  });

  it("has no tail when the active set fits the hot set", () => {
    const plan = planPollRun(active, limits(10, 2), now);
    expect(ids(plan.requested)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(plan.tail).toEqual([]);
    expect(plan.tailRequested).toEqual([]);
  });

  it("plans nothing for an empty active set", () => {
    const plan = planPollRun([], limits(2, 2), now);
    expect(plan).toEqual({ hot: [], hourly: [], hourlyRequested: [], candidates: [], tail: [], tailRequested: [], requested: [] });
  });

  it("requests the promotion candidates after the hot set, in place of as many tail games", () => {
    const candidates = [
      { universeId: 50, playerCount: 8_000 },
      { universeId: 51, playerCount: 600 },
    ];
    const plan = planPollRun(active, limits(2, 3), now, candidates);
    expect(plan.candidates).toEqual([
      { universeId: 50, priority: 8_000, lastDetailsAt: null, lastDetailsRequestAt: null },
      { universeId: 51, priority: 600, lastDetailsAt: null, lastDetailsRequestAt: null },
    ]);
    expect(ids(plan.tailRequested)).toEqual([5]);
    expect(ids(plan.requested)).toEqual([1, 2, 50, 51, 5]);
  });

  it("requests the tail games furthest past their lane's refresh interval first", () => {
    // Overdue ratios, the wait since the latest request over the lane's interval: 11 (young, 45 of 30 minutes) 1.5,
    // 12 (established, 300 of 240) 1.25, 13 (young, 20 of 30) 0.67, 14 (established, 120 of 240) 0.5. Game 15 was
    // never requested.
    const plan = planPollRun(
      [
        game(1, 900, minutesAgo(0)),
        game(14, 800, minutesAgo(120), minutesAgo(120), established),
        game(13, 700, minutesAgo(20)),
        game(12, 600, minutesAgo(300), minutesAgo(300), established),
        game(11, 500, minutesAgo(45)),
        game(15, 400, null, null, established),
      ],
      limits(1, 4),
      now,
    );
    expect(ids(plan.tailRequested)).toEqual([15, 11, 12, 13]);
  });

  it("waits its own two-hour interval for a quiet young game, below the minimum CCU", () => {
    // Overdue ratios: 24 (young, 35 of 30 minutes) 1.17, 23 (quiet, 130 of 120) 1.08, 21 (quiet, 100 of 120) 0.83,
    // 22 (young, 20 of 30) 0.67, 25 (quiet, 45 of 120) 0.38. Game 25 waited longer than game 22 but is not due yet.
    const plan = planPollRun(
      [
        game(1, 900, minutesAgo(0)),
        game(22, 300, minutesAgo(20)),
        game(24, 200, minutesAgo(35)),
        game(21, 49, minutesAgo(100)),
        game(25, 30, minutesAgo(45)),
        game(23, 10, minutesAgo(130)),
      ],
      limits(1, 4),
      now,
    );
    expect(ids(plan.tailRequested)).toEqual([24, 23, 21, 22]);
  });

  it("leaves an established game requested an hour ago behind a young game requested 40 minutes ago", () => {
    const plan = planPollRun(
      [game(1, 900, minutesAgo(0)), game(2, 800, minutesAgo(60), minutesAgo(60), established), game(3, 700, minutesAgo(40))],
      limits(1, 1),
      now,
    );
    expect(ids(plan.tailRequested)).toEqual([3]);
  });

  it("requests no more candidates than the tail slice holds", () => {
    const candidates = [50, 51, 52].map((universeId) => ({ universeId, playerCount: 100 }));
    const plan = planPollRun(active, limits(2, 2), now, candidates);
    expect(ids(plan.requested)).toEqual([1, 2, 50, 51]);
    expect(plan.tailRequested).toEqual([]);
  });
});

describe("planPollRun with hot games that census counts", () => {
  const sixRuns = Array.from({ length: 6 }, (_, index) => new Date(now.getTime() + index * 10 * 60_000));
  const busy = (universeId: number, priority: number) => inCensus(game(universeId, priority, minutesAgo(0), minutesAgo(0), established));

  it("requests an established one in exactly one run of the hour, whatever the hour", () => {
    const active = [busy(1, 900), game(2, 800, minutesAgo(0))];
    const runsWithIt = (runs: Date[]) => runs.filter((run) => ids(planPollRun(active, limits(2, 0), run).requested).includes(1));
    expect(runsWithIt(sixRuns)).toHaveLength(1);
    expect(runsWithIt(sixRuns.map((run) => new Date(run.getTime() + 60 * 60_000)))).toHaveLength(1);
  });

  it("keeps requesting the young ones, and the established ones census does not count, on every run", () => {
    const active = [
      inCensus(game(1, 900, minutesAgo(0))),
      game(2, 800, minutesAgo(0), minutesAgo(0), established),
      busy(3, 700),
    ];
    for (const run of sixRuns) expect(ids(planPollRun(active, limits(3, 0), run).hot)).toEqual([1, 2]);
  });

  it("spreads them over the runs of the hour", () => {
    const active = [12, 13, 14, 15, 16, 17].map((universeId) => busy(universeId, 900));
    const requested = sixRuns.map((run) => ids(planPollRun(active, limits(6, 0), run).hourlyRequested));
    expect(requested.map((run) => run.length)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(requested.flat().sort()).toEqual([12, 13, 14, 15, 16, 17]);
  });

  it("gives the requests they leave to the tail, after the due ones and the candidates", () => {
    const tail = [21, 22, 23, 24, 25, 26].map((universeId) => game(universeId, 100, minutesAgo(universeId)));
    const active = [game(1, 950, minutesAgo(0)), busy(2, 900), busy(3, 800), ...tail];
    // Three games of the hot set and one tail game a run. At most one of games 2 and 3 is due in the same run.
    for (const run of sixRuns) {
      const plan = planPollRun(active, limits(3, 1), run, [{ universeId: 50, playerCount: 8_000 }]);
      const due = ids(plan.hourlyRequested);
      expect(ids(plan.hourly)).toEqual([2, 3]);
      expect(plan.requested).toHaveLength(4);
      expect(ids(plan.requested).slice(0, 2 + due.length)).toEqual([1, ...due, 50]);
      expect(ids(plan.tail)).toEqual([21, 22, 23, 24, 25, 26]);
      expect(ids(plan.tailRequested)).toEqual([26, 25, 24, 23].slice(0, 2 - due.length));
    }
  });

  it("leaves an established game below the hot set to the tail, counted by census or not", () => {
    const plan = planPollRun([game(1, 900, minutesAgo(0)), busy(2, 100)], limits(1, 1), now);
    expect(ids(plan.hourly)).toEqual([]);
    expect(ids(plan.tail)).toEqual([2]);
  });

  it("has a refresh interval that holds a whole number of runs", () => {
    expect(JOB_CONFIG.poll.censusHotRefreshMinutes % JOB_CONFIG.poll.intervalMinutes).toBe(0);
  });

  it("fits a full run in the deadline at the game details spacing", () => {
    const batches = Math.ceil(JOB_CONFIG.poll.universesPerRun / JOB_CONFIG.poll.batchSize);
    expect(batches * EXTERNAL_REQUEST_CONFIG.minimumIntervalByEndpoint["games.roblox.com/v1/games"]).toBeLessThanOrEqual(JOB_CONFIG.poll.deadlineMs);
  });
});

describe("tailLane", () => {
  const days = (count: number) => count * 24 * 60;

  it("counts a game created within the maximum age as young and one created exactly that long ago as established", () => {
    expect(tailLane(game(1, 100, null, null, minutesAgo(days(90) - 1)), now, lanes)).toBe("young");
    expect(tailLane(game(1, 100, null, null, minutesAgo(days(90))), now, lanes)).toBe("established");
    expect(tailLane(game(1, 100, null, null, established), now, lanes)).toBe("established");
  });

  it("counts a young game below the minimum CCU as quiet, and an established one as established whatever its CCU", () => {
    expect(tailLane(game(1, 49, null), now, lanes)).toBe("quiet");
    expect(tailLane(game(1, 0, null), now, lanes)).toBe("quiet");
    expect(tailLane(game(1, 50, null), now, lanes)).toBe("young");
    expect(tailLane(game(1, 10, null, null, established), now, lanes)).toBe("established");
  });
});

describe("medianTailDetailsMinutesByLane", () => {
  it("reports the median details age of each lane among the tail games requested", () => {
    const requested = [
      game(11, 100, minutesAgo(30)),
      game(12, 100, minutesAgo(40)),
      game(16, 20, minutesAgo(130)),
      game(13, 100, minutesAgo(200), minutesAgo(200), established),
      game(14, 100, minutesAgo(260), minutesAgo(260), established),
      game(15, 100, minutesAgo(300), minutesAgo(300), established),
    ];
    expect(medianTailDetailsMinutesByLane(requested, new Set(), now, lanes)).toEqual({ young: 35, quiet: 130, established: 260 });
    // Game 14 was not answered.
    expect(medianTailDetailsMinutesByLane(requested, new Set([14]), now, lanes)).toEqual({
      young: 35,
      quiet: 130,
      established: 250,
    });
  });

  it("reports no age for a lane without a requested game", () => {
    expect(medianTailDetailsMinutesByLane([game(11, 100, minutesAgo(30))], new Set(), now, lanes)).toEqual({
      young: 30,
      quiet: null,
      established: null,
    });
  });
});

describe("medianTailDetailsMinutes", () => {
  const tailRequested = [
    game(5, 500, null),
    game(8, 450, minutesAgo(26 * 24 * 60), minutesAgo(30)),
    game(4, 600, minutesAgo(50)),
    game(7, 300, minutesAgo(40)),
  ];

  it("reports the median age of the details among the tail games requested, skipping never-detailed games", () => {
    expect(medianTailDetailsMinutes(tailRequested, new Set(), now)).toBe(50);
    expect(medianTailDetailsMinutes(tailRequested.slice(2), new Set(), now)).toBe(45);
    expect(medianTailDetailsMinutes(tailRequested.slice(0, 1), new Set(), now)).toBeNull();
    expect(medianTailDetailsMinutes([], new Set(), now)).toBeNull();
  });

  it("is not pinned by a game that re-enters the active set with old details", () => {
    const rotation = [20, 22, 24, 26, 28].map((minutes, index) => game(10 + index, 100, minutesAgo(minutes)));
    expect(medianTailDetailsMinutes([...rotation, game(9, 100, minutesAgo(41_260))], new Set(), now)).toBe(25);
  });

  it("leaves out the games Roblox did not answer, whose details stay old forever", () => {
    expect(medianTailDetailsMinutes(tailRequested, new Set([8]), now)).toBe(45);
    expect(medianTailDetailsMinutes(tailRequested, new Set([8, 4]), now)).toBe(40);
    expect(medianTailDetailsMinutes(tailRequested, new Set([8, 4, 7]), now)).toBeNull();
  });

  it("never reports a negative age", () => {
    expect(medianTailDetailsMinutes([game(9, 100, new Date(now.getTime() + 60_000))], new Set(), now)).toBe(0);
  });
});
