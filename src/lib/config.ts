export const ROBLOX_DISCOVERY_CHARTS = [
  "top-trending",
  "up-and-coming",
  "top-playing-now",
  "fun-with-friends",
  "top-revisited",
  "trending-in-simulation",
  "trending-in-survival",
  "trending-in-action",
  "trending-in-rpg",
  "trending-in-shooter",
  "trending-in-strategy",
  "trending-in-sports-and-racing",
  "trending-in-roleplay-and-avatar-sim",
  "trending-in-party-and-casual",
  "trending-in-obby-and-platformer",
  "trending-in-puzzle",
  "trending-in-shopping",
  "trending-in-entertainment",
  "top-rated",
  "most-popular",
  "top-paid-access",
  "top-earning",
] as const;

export type RobloxDiscoveryChart = (typeof ROBLOX_DISCOVERY_CHARTS)[number];

export const EXTERNAL_REQUEST_CONFIG = {
  defaultTimeoutMs: 10_000,
  defaultRetries: 3,
  rateLimitBaseDelayMs: 5_000,
  serverErrorBaseDelayMs: 500,
  maximumRetryDelayMs: 60_000,
  retryJitterMs: 750,
  minimumIntervalByHost: {
    "apis.roblox.com": 1_300,
    "games.roblox.com": 500,
    "thumbnails.roblox.com": 500,
  } satisfies Record<string, number>,
  // Keyed by host and exact path, without the query string (pacedEndpoint in src/lib/api/http.ts). A request waits for
  // both its host's spacing and its endpoint's.
  minimumIntervalByEndpoint: {
    // Game details. Production measured a hidden per-IP limit on 2026-10-21 that counts ids, not requests: 50 ids every
    // 2 s got a 429 on the 6th request (300 ids in about 10 s); at 0.5 s every poll run got about four 429s, each
    // followed by a 33–55 s reset, about 500 ids per minute; 1 id every 2 s ran 40 requests without one. The
    // x-ratelimit-* headers kept reporting "300;w=60" with 287–290 remaining, so they do not describe this limit, and
    // /v1/games/votes on the same host is not affected. 50 ids every 7 s is about 430 ids per minute.
    "games.roblox.com/v1/games": 7_000,
  } satisfies Record<string, number>,
  // A 429 from an endpoint above multiplies its spacing by this for the rest of the process, up to the maximum.
  rateLimitSlowdownFactor: 1.5,
  maximumEndpointIntervalMs: 30_000,
} as const;

export const ROBLOX_REGION = {
  country: process.env.ROBLOX_COUNTRY || "all",
  device: process.env.ROBLOX_DEVICE || "computer",
} as const;

// Intervals and timeouts must match ops/systemd (src/lib/ops/systemd.test.ts checks them).
export const JOB_CONFIG = {
  census: {
    intervalMinutes: 10,
    timeoutMs: 9 * 60_000,
    promotionMinimumCcu: 100,
    resolutionBudgetMs: 150_000,
    resolutionRetryDays: 7,
    maximumListSizeChange: 0.3,
    // A shorter list is truncated even without a baseline; Rolimon's lists about 7,800 places.
    minimumListed: 1_000,
    // A larger share of malformed entries means Rolimon's changed its format.
    maximumRejectedShare: 0.05,
    baselineMaxAgeHours: 6,
    // Fewer failures with nothing resolved are one bad place, not an outage of the resolution API.
    stalledResolutionFailures: 3,
  },
  poll: {
    // Every 10 minutes, the design's fallback once the game details endpoint proved rate limited: at its 7 s spacing
    // (EXTERNAL_REQUEST_CONFIG.minimumIntervalByEndpoint) the active set no longer fits a 5-minute slot.
    intervalMinutes: 10,
    timeoutMs: 9 * 60_000,
    // 450 s at one request every 7 s is about 64 requests of 50 games, about 3,200 games; the games planned beyond
    // that are shed, last in the request order first. Leaves 90 s before the timeout for a batch that started just
    // before the deadline and is still in its retries.
    deadlineMs: 7.5 * 60_000,
    batchSize: 50,
    // The active set (about 4,300 games on 2026-10-21, 9,768 on 2026-10-25 once explore promoted what it found) no
    // longer fits one run. Each run requests universesPerRun games: the hot set, the first hotUniverses of the active
    // set in priority order, then as many of the other games, the tail, as fit, furthest past their lane's refresh
    // interval (never-requested games first): a game Roblox does not answer is retried once per interval, not on every
    // run. The hot set goes first, so the deadline sheds tail games before any hot game.
    // 3,150 games = 63 requests × 7 s ≈ 441 s, within the 450 s deadline.
    hotUniverses: 2_000,
    universesPerRun: 3_150,
    // Established hot games that census counts every 10 minutes are requested once an hour instead of on every run, a
    // sixth of them in each run: poll adds only their visits, favorites and metadata. An hour, not the established
    // lane's four, because rising_games compares the whole market hour by hour, and these games are most of its CCU. On
    // 2026-12-29 they were 779 of the 2,000 hot games: the tail gets about 1,800 requests a run instead of 1,150.
    // A multiple of intervalMinutes.
    censusHotRefreshMinutes: 60,
    // How long a tail game waits between two requests. Young games, created within the Radar's widest age filter
    // (RADAR_CONFIG.ageOptionsDays), are the only ones the Radar lists, and their hourly readings date its crossings
    // and pair its weekday-safe growth. Census counts the CCU of nearly every established tail game every 10 minutes,
    // so poll adds little more than their visits, favorites and metadata; a game that breaks out joins the hot set.
    // Quiet games are young games below ACTIVE_SET_CONFIG.minimumCcu (50), the Radar's lowest CCU filter: active only
    // because they are young and had players this week, and almost never in census. Two hours matches
    // RADAR_CONFIG.velocityMaximumGapHours, so their rise can still be dated, and their first reading at 50 CCU or more
    // moves them to the young lane. On 2026-10-25 the tail held 2,240 young and 5,528 established games: about 2,240 × 2 + 5,528 / 4 ≈ 5,860
    // requests an hour, against 6,300–6,900 (1,150 a run, fewer when candidates take their place). One rotating tail
    // refreshed every game every 70 minutes. On 2026-11-23 it held 3,150 young, 1,934 quiet and 5,015 established
    // games: about 3,150 × 2 + 1,934 / 2 + 5,015 / 4 ≈ 8,520 an hour, down from 11,420 with the quiet games every
    // 30 minutes, which had slowed the young lane to 50 minutes and the established one to 6–8 hours. On 2026-12-29 it
    // held 4,516 young, 3,597 quiet and 5,254 established games: about 12,140 an hour, for the 10,800 left once the
    // established hot games are read hourly, against 6,900 before. When the tail outgrows the budget, every lane slows
    // down in proportion.
    tailRefreshMinutes: { young: 30, quiet: 120, established: 240 },
    // Of the games requested (the hot set and the tail slice), not of the whole active set.
    minimumReturnedShare: 0.95,
    maximumConsecutiveFailedBatches: 3,
    // Universe ids of the requested games Roblox did not answer, kept in the run's stats (missingSample).
    missingSampleSize: 10,
    // Universes that explore found and the games table does not hold (discovery_candidates). Each run requests the
    // busiest of them after the hot set, in place of as many tail games: promotion then stays within the game details
    // budget instead of adding requests beside poll's. 100 per run promotes up to 600 games an hour.
    candidatesPerRun: 100,
    // A candidate no discovery listed again for this long is dropped: it lost its players or left the results.
    candidateMaximumAgeHours: 24,
    // A candidate Roblox did not answer (moderated or deleted) waits this long before it is requested again.
    candidateRetryHours: 6,
  },
  votes: {
    intervalMinutes: 60,
    timeoutMs: 30 * 60_000,
    deadlineMs: 25 * 60_000,
    batchSize: 50,
    minimumReturnedShare: 0.95,
    maximumConsecutiveFailedBatches: 3,
  },
  charts: {
    intervalMinutes: 60,
    timeoutMs: 30 * 60_000,
    minimumSortShare: 0.8,
    // A sort with a larger share of malformed entries is too incomplete to stand for the ranking: it counts as failed.
    maximumMalformedShare: 0.2,
  },
  explore: {
    intervalMinutes: 60,
    // Search answers one request per minute from the production IP (x-ratelimit-limit "1;w=60", enforced with 429s,
    // measured on 2026-10-22; a residential IP gets 4 per second), so the run spends most of its hour searching.
    timeoutMs: 55 * 60_000,
    // No request starts after this. Leaves time for the wait of a search that started just before it, and for writes.
    deadlineMs: 45 * 60_000,
    // Seeds: the young games with at least this average hourly CCU over the window, busiest first. Their titles make
    // the search vocabulary.
    seedMaximumAgeDays: 60,
    seedWindowHours: 6,
    seedMinimumCcu: 50,
    // Sized for the recommendations explore expanded until 2026-10-27, when Roblox started answering them only to
    // signed-in sessions; kept, since it shapes the vocabulary (398 words on 2026-10-31).
    seedCount: 1_000,
    // A word becomes a search term once this many seed titles share it; with fewer titles available, every one of them.
    minimumTermTitles: 2,
    // Page 2 lists smaller games than page 1: on 2026-10-22 it found more untracked games than page 1 did.
    searchPagesPerTerm: 2,
    // Terms are searched in order of titles × hours since their last search, the hours capped here (a term not searched
    // within the cap counts the cap). The most shared words come back every run or two and the rarest every one to four
    // days. A one-day cap would starve them: simulated on 2026-10-22, a vocabulary twice today's 232 words left every
    // word of two titles unsearched for good.
    termRecencyCapHours: 7 * 24,
    // The global sorts list a game only once it leads worldwide; a game rising in one market enters that country's
    // sorts first (on 2026-10-22, Steal the Moon was in Up-and-Coming for the US and Great Britain only).
    countrySortIds: ["up-and-coming", "top-trending"],
    // Every country answers its own lists. On 2026-10-22, right after a run had queued what the first 14 listed, the
    // others listed 114 more untracked games at 50+ CCU, 28 of them above 1,000; +1 Paper Plane (3.3k) was in
    // Up-and-Coming for Egypt, Lebanon, Palestine, Uzbekistan and Armenia only. The sort endpoint allows 50 requests a
    // minute from the production IP (x-ratelimit-limit "50;w=60", measured the same day) and apis.roblox.com's 1.3 s
    // spacing keeps a run under 47: the 218 sorts take about 5 minutes, before the search.
    countries: [
      "us", "br", "ph", "id", "mx", "gb", "de", "fr", "ca", "au", "th", "sa", "vn", "tr",
      "ae", "al", "am", "ar", "at", "az", "ba", "bd", "be", "bg", "bh", "bo", "by", "ch", "cl", "co", "cr", "cy",
      "cz", "dk", "do", "dz", "ec", "ee", "eg", "es", "fi", "ge", "gh", "gr", "gt", "hk", "hn", "hr", "hu", "ie",
      "il", "in", "iq", "is", "it", "jm", "jo", "jp", "ke", "kh", "kr", "kw", "kz", "la", "lb", "lk", "lt", "lu",
      "lv", "ly", "ma", "md", "mk", "mm", "mn", "mt", "my", "ng", "ni", "nl", "no", "np", "nz", "om", "pa", "pe",
      "pk", "pl", "pr", "ps", "pt", "py", "qa", "ro", "rs", "ru", "se", "sg", "si", "sk", "sv", "tn", "tt", "tw",
      "ua", "uy", "uz", "ve", "za",
    ],
    minimumDiscoveryCcu: 50,
  },
  thumbnails: {
    intervalMinutes: 60,
    timeoutMs: 30 * 60_000,
    // Leaves room before the timeout for a batch that started just before the deadline and is still in its retries.
    deadlineMs: 20 * 60_000,
    batchSize: 50,
    // Unanswered batches in a row that point to an outage of the thumbnail endpoint rather than to bad games.
    maximumConsecutiveFailedBatches: 3,
    refreshHours: 24,
    // A never-checked game that Roblox answered as pending, with an error or not at all waits this long, behind new
    // games and refreshes, before it is requested again: an image in review still arrives within hours, while deleted
    // or moderated games no longer head every run. Each one costs four requests a day instead of 24.
    retryUnansweredAfterHours: 6,
    refreshMinimumCcu: 50,
    // A checked game is refreshed only while its CCU is this recent: a game Roblox stops returning keeps its last CCU.
    refreshMaximumCcuAgeHours: 24,
    maximumGamesPerRun: 4_000,
    // Every answer counts, including "no custom thumbnail", "pending" and "error"; only unanswered games are missing.
    minimumAnsweredShare: 0.9,
  },
  // The classify job (docs/plans/2026-10-29-radar-v2-classification-job.md). The owner chose Sonnet 5.5 and prompt v3 on
  // 2026-10-29: $0.0022 a game in batches, with the cached prompt read in 99 of 100 requests in every run.
  classify: {
    intervalMinutes: 60,
    timeoutMs: 30 * 60_000,
    // The runner's timeout does not stop a run, so a submission must finish well before it: uploading 1,000 requests with
    // images takes tens of MB. A run past this point does not submit; the next run submits the same games.
    latestSubmissionMs: 20 * 60_000,
    // The SDK's default of 10 minutes would let a create started at the latest moment outlast the runner's timeout.
    createTimeoutMs: 5 * 60_000,
    model: "claude-sonnet-5-5",
    // 1,000 requests with their JPEG thumbnails weigh about 70 MB, under the 256 MB limit of a batch. One open batch at a
    // time, so at most one per hourly run.
    maximumGamesPerBatch: 1_000,
    // Over the last 24 hours of submissions: the backfill of about 13,650 games takes about 2.5 days, and a runaway costs
    // at most about $13 a day.
    maximumRequestsPerDay: 6_000,
    // Classifications from an older prompt count as outdated. Raising it reclassifies them at the caps above.
    minimumPromptVersion: 3,
    // A game never classified waits for its first thumbnail check, which the thumbnails job runs ten minutes before this
    // job, for this long after its first observation: it is classified once from its text alone if the check never comes.
    thumbnailWaitHours: 6,
    // A failed game waits this long, and is given up after this many failures with the same title.
    retryFailedAfterHours: 24,
    maximumFailedAttempts: 3,
    // A collected batch with a larger share of failed games degrades the run.
    maximumFailedShare: 0.05,
  },
  // The early breakout alerts job (docs/plans/2026-11-11-radar-v2-early-alerts-design.md).
  alerts: { intervalMinutes: 60, timeoutMs: 10 * 60_000 },
} as const;

// The database sessions of the scripts and the dashboard, and how they end. A job's statement timeout is its own
// timeoutMs.
export const DATABASE_SESSION_CONFIG = {
  // Jobs, `collect` and the legacy import: a blocked lock fails its statement instead of stalling the run.
  lockTimeoutMs: 30_000,
  // Migrations take exclusive locks: one blocked behind a running job gives up instead of queueing every later query
  // on the table behind it.
  migrationLockTimeoutMs: 10_000,
  // `status` is read-only and interactive: it gives up quickly rather than waiting behind a migration or a lock.
  statusStatementTimeoutMs: 30_000,
  statusLockTimeoutMs: 5_000,
  // Every statement of the legacy import commits on its own and stays short: one window, one page or one refresh.
  legacyImportStatementTimeoutMs: 10 * 60_000,
  // The dashboard (radar-web) only reads: its sessions are read-only, a slow page gives up instead of holding a
  // connection, and its pool stays small beside the jobs' connections.
  dashboardStatementTimeoutMs: 15_000,
  dashboardLockTimeoutMs: 5_000,
  dashboardMaxConnections: 5,
  // Scripts exit after this even when a query left running by a timed-out job keeps its client checked out.
  closeTimeoutMs: 5_000,
  // A run still marked running this long after its timeout belongs to a process that crashed or was killed.
  abandonedRunGraceMs: 60_000,
} as const;

export const ACTIVE_SET_CONFIG = {
  minimumCcu: 50,
  lookbackHours: 24,
  censusLookbackMinutes: 30,
  recentGameMaximumAgeDays: 90,
  recentGameActivityDays: 7,
} as const;

export const STATUS_CONFIG = {
  coverageMinimumCcu: 100,
  // A listed place counts as tracked when poll read its game within this window. Poll reads an established tail game
  // every 4 hours (JOB_CONFIG.poll.tailRefreshMinutes), and an observation carries its slot, the run's start floored to
  // 10 minutes, while the game is read up to the 7.5-minute deadline into its run: 6 hours leaves room for a few shed
  // runs. A place outside it is one the radar does not follow at all (unresolved, never promoted, or a game Roblox
  // does not answer) or a tail that fell far behind; how long each lane waits is the tail refresh (poll's
  // medianTailDetailsMinutes).
  trackedWithinMinutes: 6 * 60,
  // The window of the run counts, the 429 figures, the last error, the census list lookup and the data totals.
  summaryWindowHours: 24,
} as const;

// The Radar page and rising_games (drizzle/0020_hourly_lookups.sql, design section 5A). The SQL function takes
// every value below as a parameter; docs/operations.md shows a call with them for analysis sessions.
export const RADAR_CONFIG = {
  // Filters on the real age, from the Roblox creation date.
  ageOptionsDays: [14, 30, 90],
  defaultAgeDays: 30,
  minimumCcuOptions: [50, 100, 500, 1_000, 5_000],
  defaultMinimumCcu: 100,
  // The current window: the whole UTC hours before as_of. Acceleration compares its average CCU with the window
  // before it; weekday-safe growth compares the game's share of tracked CCU with its share in the same hours one week
  // earlier, among the games read in both.
  windowHours: 24,
  // The growth score is ln((share now × market + k) / (share a week ago × market + k)), in CCU at the current market
  // size: k keeps a game going from 5 to 50 CCU from outranking real risers. A game poll did not read a week ago is
  // compared through the census of its places when Rolimon's listed them in both windows. Otherwise it counts from 0,
  // ln((CCU + k) / k), when it is new or when census stored a list in every hour of the week-ago window without it (too
  // few players for Rolimon's); otherwise it has no score.
  smoothingCcu: 100,
  // A peak that reaches this multiple of the window's median hourly CCU, while the window's last hour is back under
  // it, is an event (admin abuse, a promotion) rather than organic growth. The median of the same window, not of seven
  // days: a game rising tenfold in a week would otherwise flag every hour of its rise; and a breakout still rising at
  // the end of the window is no event.
  eventPeakToMedianRatio: 3,
  eventMinimumSamples: 12,
  // Velocity: hours from the start to the middle threshold and from the middle to the end one, measured only when
  // the radar (poll or census) saw the game below the threshold it starts from.
  velocityThresholds: { start: 100, middle: 1_000, end: 10_000 },
  // Velocity is measured only when the reading before each crossing is at most this many hours older: v2 reads every
  // game the Radar lists at least hourly (poll every 30 minutes, census every 10), while v1 read 6–7 hours a day, so a
  // crossing across a longer gap cannot be dated.
  velocityMaximumGapHours: 2,
  pageSize: 100,
} as const;

// Format lifecycle (docs/plans/2026-11-11-radar-v2-format-stats.md): the parameters of format_weeks and format_stats.
export const FORMAT_CONFIG = {
  // format_weeks returns this many complete UTC weeks before as_of.
  weeks: 12,
  // Weeks starting before this Monday are "top": the radar then tracked about 3,800 of the biggest games, about
  // 11,000 since. A trend never compares the two.
  fullCoverageFrom: "2026-10-19",
  // A hit: an entrant whose daily peak reaches a threshold within hitDays of its Roblox creation date.
  hitDays: 14,
  hitThresholds: { small: 1_000, large: 10_000 },
  // Wave age counts from the first day a game of the format peaked at this CCU.
  waveCcu: 10_000,
  // Followers: the format's games of these ranks, in order of creation.
  followerRanks: { first: 2, last: 10 },
  // The phase rule, in order (provisional ratios, measured in S3).
  trendWeeks: 4,
  minimumGames: 5,
  minimumCcu: 1_000,
  emergingDays: 28,
  risingShareRatio: 1.25,
  decliningShareRatio: 0.8,
  leaderCarryShare: 0.5,
} as const;

// Early breakout alerts (docs/plans/2026-11-11-radar-v2-early-alerts-design.md). Measured on 2026-11-11: a median of
// about 4 days from 1,000 to 10,000 CCU, and 270–350 games under 30 days old crossing 1,000 CCU a week.
// The age, wave and word values were chosen with `npm run alerts:backtest` on 2026-11-12, over 2026-08-25 to
// 2026-11-11, averaged over the weeks from 2026-10-19, when the radar went from about 3,800 to 11,000 tracked games.
// The first values (30 days, ranks 2 and 3 over the lookback, a 14-day window, 2 titles) pushed 74 waves a week and put
// 35 games a day in the digest; these give 4 pushes a week and 8 digest games a day, and push the realistic ragdoll
// wave on 2026-10-22. The runs are in the plan's "Execution notes"
// (docs/plans/2026-11-11-radar-v2-early-alerts.md).
export const ALERT_CONFIG = {
  // A game crossing this CCU is a breakout candidate.
  crossingCcu: 1_000,
  // A breakout is a game that crossed the threshold at most this many days after its creation (the design's value).
  // Priors and first-breakout checks see all of them.
  maximumAgeDays: 30,
  // An alert is decided only for a candidate that crossed within this many days of its creation; older breakouts
  // still count as priors. The design's median is 13.5 days to 1,000 CCU, and candidates under 12 days keep the
  // digest under 10 games a day (backtest of 2026-11-12 over 2026-08-25 to 2026-11-11, full-coverage weeks from
  // 2026-10-19: the start values gave 35 digest games a day, these about 8).
  candidateMaximumAgeDays: 12,
  // How far back a key's prior breakouts count before a candidate's crossing.
  lookbackDays: 60,
  // A crossing older than this is no longer news.
  candidateWindowHours: 48,
  // A candidate not yet classified waits this long for its format before it is judged without it.
  unclassifiedWaitHours: 12,
  // A wave alert fires for the game that is the 3rd breakout of a pattern key within waveWindowDays (the owner's
  // "second (or third)", the third). Backtest of 2026-11-12: the start values pushed 74 a week, these about 4 a
  // week, and the realistic ragdoll wave was pushed on 2026-10-22.
  waveRanks: [3],
  // The breakouts counted for a wave must cross within this many days of the candidate (4 days gives about 3 pushes
  // a week, 6 about 4).
  waveWindowDays: 5,
  // A wave tolerates this many older breakouts of the key (in the lookback, outside the window). Ragdoll had two
  // (10-12, 10-15) before its burst of three on 10-22, so 1 would miss it.
  waveMaximumOlderBreakouts: 2,
  // A pattern that alerted a wave stays silent this long.
  waveCooldownDays: 30,
  // A title word is a pattern key only when at least this many titles carry it: 50 stops generic and one-off words
  // from forming waves...
  minimumWordGames: 50,
  // ...and at most this share of all titles does: a word in more is too generic to point to one trend.
  maximumWordShare: 0.01,
  // The daily digest goes out at this hour of this time zone.
  digestHour: 8,
  digestTimeZone: "Europe/Paris",
  // The digest lists at most this many games.
  digestMaximumGames: 10,
  // Per pattern key, the tracked games created in this many last days are counted on the alert card.
  recentGamesDays: 14,
  // The classify job runs every hour. Once its last successful run is this old, new games reach the alerts without a
  // format and are judged on their title words alone, which almost never makes an alert: the alerts job then warns
  // the owner in Discord. From 2026-11-27 to 2026-12-14 the job failed on a refused API key, the alerts stopped
  // within a week, and the alerts job kept reporting success.
  classificationStaleHours: 6,
  // While the classification stays stale, the warning is repeated after this long.
  classificationWarningRepeatHours: 24,
  // A Discord webhook call is abandoned after this long.
  discordTimeoutMs: 10_000,
  // Discord's limits on one webhook message, all counted in UTF-16 code units (`string.length`): content, title,
  // description, field name and value, fields per embed, embeds per message, and all embed texts of a message together.
  discordContentCharacters: 2_000,
  discordTitleCharacters: 256,
  discordDescriptionCharacters: 4_096,
  discordFieldNameCharacters: 256,
  discordFieldValueCharacters: 1_024,
  discordMaximumFields: 25,
  discordMaximumEmbeds: 10,
  discordMessageCharacters: 6_000,
  // A wave card shows at most this many pattern keys, and per key this many prior breakouts.
  cardMaximumKeys: 8,
  cardMaximumPriors: 5,
  // A game name on a card is cut to this many characters inside lists.
  cardNameCharacters: 48,
  // A digest embed is compact: its pattern line and concept command are cut to these lengths.
  digestPatternCharacters: 160,
  digestCommandCharacters: 100,
} as const;

// The game page (src/app/games/[universeId]).
export const GAME_VIEW_CONFIG = {
  // The detailed curve: every observation of these last days.
  recentDays: 14,
  // Session length and favorites per visit come from the visits, favorites and hourly CCU of this window, and only
  // when its observations span the minimum: a few hours of a new game say little about its sessions.
  engagementDays: 7,
  engagementMinimumHours: 24,
  // Chart presence: the best rank over the last hours (monetization: Top Earning against Top Playing Now), and the
  // hours ranked over the last days (retention: Top Revisited).
  chartBestRankHours: 24,
  chartRecentDays: 7,
  timelineEntries: 40,
} as const;

// npm run concept (scripts/concept.ts): every Roblox attempt at a concept, for analysis sessions on the owner's
// machine. The diagnosis thresholds come from the stone-skipping check of 2026-10-26: the attempts before the owner's
// game had 6,720 to 57,235 visits, the two from early September 88% and 93% likes on 24 and 681 votes, and none had
// players.
export const CONCEPT_CHECK_CONFIG = {
  // Page 2 lists smaller games than page 1, as for explore's terms.
  searchPagesPerPhrase: 2,
  // Attempts created this recently mean the race has started.
  recentDays: 14,
  // The daily curve of a tracked attempt goes back this far.
  historyDays: 60,
  diagnosis: {
    // Fewer visits and players than these: no audience. A new attempt with few visits but players already has one.
    noAudienceMaximumVisits: 10_000,
    noAudienceMaximumPlayers: 100,
    // At least this share of likes on at least this many votes, with fewer players and visits than the maximums: liked
    // but stuck. The visits cap keeps out games that found an audience and lost it: on the live check of 2026-10-26,
    // "[NEW]Stone Miner Evolution" had 91% likes, 2 players and 8.7 million visits; the liked attempts it should name had
    // 9,309 to 174,791.
    likedMinimumRatio: 0.85,
    likedMinimumVotes: 20,
    stuckMaximumPlayers: 100,
    stuckMaximumVisits: 1_000_000,
    // Players at most this share of a tracked peak of at least the minimum: fading.
    fadingMinimumPeakCcu: 1_000,
    fadingMaximumShareOfPeak: 0.1,
  },
} as const;

// The Healthchecks checks (npm run provision:healthchecks). Periods come from JOB_CONFIG; graces from here.
export const HEALTHCHECKS_CONFIG = {
  // A run may use its whole timeoutMs before it pings, so a heartbeat is late only after that plus this margin.
  heartbeatGraceMarginMinutes: 5,
  // A degraded run pings only the heartbeat: the quality check alerts after this long without a fully successful
  // run. It stays below the census baselineMaxAgeHours, so an alert fires before the census loses its baseline.
  qualityGraceMinutes: 60,
  // Checks of the operations units (ops/systemd); ops/bin scripts ping the same slugs.
  operations: {
    deploy: {
      slug: "radar-deploy",
      name: "deploy",
      periodMinutes: 5,
      graceMinutes: 30,
      description: "Every run of radar-deploy.timer, also when there is nothing to deploy.",
    },
    system: {
      slug: "radar-system",
      name: "system",
      periodMinutes: 15,
      graceMinutes: 15,
      description: "Disk usage, WAL archiving and TimescaleDB policies (npm run system-check).",
    },
    backup: {
      slug: "radar-backup",
      name: "backup",
      periodMinutes: 24 * 60,
      graceMinutes: 3 * 60,
      description: "Daily pgBackRest backup to R2 (differential, full on Sundays).",
    },
    restoreTest: {
      slug: "radar-restore-test",
      name: "restore test",
      periodMinutes: 7 * 24 * 60,
      graceMinutes: 6 * 60,
      description: "Weekly restore of the latest backup into a scratch cluster.",
    },
  },
} as const;

// npm run system-check, every 15 minutes (radar-system-check.timer), reported to the radar-system check.
export const SYSTEM_CHECK_CONFIG = {
  // Past this share of the root filesystem there is still time to add a volume or prune before PostgreSQL stops.
  maximumDiskUsedShare: 0.7,
  // archive_timeout (ops/bin/configure-backups.sh) archives a WAL segment at least every 5 minutes while the database
  // writes: no archive for this long means archiving stalled and point-in-time recovery stopped.
  maximumArchiveAgeMinutes: 30,
  // A TimescaleDB policy is late after this many schedule intervals without success (and at least the minimum):
  // compression, retention and aggregate refreshes keep the active-set query fast and the disk bounded.
  lateJobIntervals: 3,
  minimumLateJobMinutes: 60,
} as const;

// The classification trial (docs/plans/2026-10-28-radar-v2-classification-trial.md); the production job reuses the
// request settings, prices and description length.
export const CLASSIFICATION_CONFIG = {
  effort: "low",
  // Thinking counts against it; a classification answer is a few hundred tokens.
  maxTokens: 8_000,
  // Descriptions are keyword-stuffed: the start carries the pitch, the rest is codes and update notes.
  descriptionMaxCharacters: 1_000,
  thumbnailJpegQuality: 80,
  thumbnailDownloadConcurrency: 8,
  batchPollIntervalMs: 30_000,
  // Most batches end within an hour; a rerun of the command resumes polling after this.
  batchMaximumWaitMs: 2 * 60 * 60_000,
  // On 2026-10-29 a 200-request Opus batch read its one-hour cached prompt in only 80 requests, and the 120 writes at
  // twice the input price made 2.1 of its 2.75 dollars. A five-minute write costs 1.25 times the input price, so it
  // costs less whenever a batch reads the cache this rarely; Haiku read it in 199 requests either way.
  cacheTtl: "5m",
  // USD per million tokens, Anthropic list prices on 2026-10-28. Batches bill half of every price.
  pricing: {
    "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
    "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.2 },
    "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  },
  cacheWriteMultiplier: 1.25,
  batchDiscount: 0.5,
  sample: {
    youngDays: 60,
    // Postgres regular expressions on the title, tried in this order; the first match sets the game's stratum.
    waves: [
      { stratum: "plus-one", pattern: "(^|[^0-9a-z])\\+1([^0-9]|$)" },
      { stratum: "verb-for-reward", pattern: "\\mfor\\M.*\\m(eggs?|animals?|pets?|dinos?|brainrots?)\\M" },
      { stratum: "steal", pattern: "\\msteal\\M" },
      { stratum: "eggs", pattern: "\\meggs?\\M" },
      { stratum: "fart", pattern: "\\mfart" },
    ],
    // Young games that match no wave, by all-time peak CCU.
    youngPeakBuckets: [
      { stratum: "young-under-100", below: 100 },
      { stratum: "young-100-1k", below: 1_000 },
      { stratum: "young-1k-10k", below: 10_000 },
      { stratum: "young-10k-plus", below: null },
    ],
  },
  trials: {
    // The owner's +1 Stone Skipping is always in the comparison.
    comparison: {
      seed: "comparison-2026-10-28",
      requiredUniverseIds: [10765298801],
      quotas: {
        "plus-one": 20, "verb-for-reward": 12, steal: 12, eggs: 16, fart: 5,
        "young-under-100": 25, "young-100-1k": 30, "young-1k-10k": 30, "young-10k-plus": 25, established: 24,
      },
    },
    review: {
      seed: "review-2026-10-28",
      requiredUniverseIds: [],
      quotas: {
        "plus-one": 10, "verb-for-reward": 6, steal: 6, eggs: 8, fart: 2,
        "young-under-100": 13, "young-100-1k": 15, "young-1k-10k": 15, "young-10k-plus": 13, established: 12,
      },
    },
  },
} as const;
