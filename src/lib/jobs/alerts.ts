import {
  markAlertsSent,
  readBreakouts,
  readCardFacts,
  readGameFormats,
  readLastSentAt,
  readPastAlerts,
  readTrackedGames,
  readUnsentAlerts,
  recordAlerts,
} from "@/db/alerts";
import { latestRunWithStat, readLastSuccessAt } from "@/db/job-runs";
import { staleClassificationHours } from "@/lib/alerts/classification-health";
import { decideAlerts } from "@/lib/alerts/decide";
import { digestDue } from "@/lib/alerts/digest-time";
import {
  alertEvidence,
  classificationWarningMessage,
  digestMessage,
  DiscordError,
  postDiscord,
  waveMessage,
  type AlertEvidence,
} from "@/lib/alerts/discord";
import { trackedGameKeys } from "@/lib/alerts/keys";
import type { Breakout } from "@/lib/alerts/types";
import { ALERT_CONFIG, JOB_CONFIG } from "@/lib/config";
import { logger } from "@/lib/logger";
import type { JobDefinition } from "./runner";

export interface AlertsDependencies {
  // Read inside the run: the URL is a secret that only the alerts unit loads, and it never reaches a log, stat or row.
  webhookUrl: () => string | undefined;
  post?: typeof postDiscord;
}

const dayMs = 24 * 60 * 60 * 1000;
const hourMs = 60 * 60 * 1000;

// Records the alerts the breakouts call for, then sends them: each wave on its own right away, the first breakouts in
// one digest once per local day. An alert is recorded before it is sent and marked sent after its post succeeded, so a
// failed post leaves it for the next run. Last, it warns when the classify job stopped succeeding: its games then reach
// the decision without a format, and the alerts dry up while every run still succeeds.
export function createAlertsJob(dependencies: AlertsDependencies): JobDefinition {
  const config = JOB_CONFIG.alerts;
  const post = dependencies.post ?? postDiscord;
  return {
    name: "alerts",
    intervalMinutes: config.intervalMinutes,
    timeoutMs: config.timeoutMs,
    async run({ db, now }) {
      // Keys of every tracked game: the count of games per key is the card's keyGames.
      const tracked = await readTrackedGames(db);
      const formats = await readGameFormats(
        db,
        tracked.map((game) => game.universeId),
      );
      const keysOf = trackedGameKeys(tracked, formats);
      const keyGames: Record<string, { tracked: number; recent: number }> = {};
      const recentSince = now.getTime() - ALERT_CONFIG.recentGamesDays * dayMs;
      for (const game of tracked) {
        const keys = keysOf.get(game.universeId) ?? [];
        const recent = game.robloxCreatedAt !== null && game.robloxCreatedAt.getTime() >= recentSince;
        for (const key of keys) {
          const entry = (keyGames[key] ??= { tracked: 0, recent: 0 });
          entry.tracked += 1;
          if (recent) entry.recent += 1;
        }
      }

      const found = await readBreakouts(db, {
        // A candidate can be 48 hours old, and its priors reach back lookbackDays before it.
        createdSince: new Date(
          now.getTime() -
            (ALERT_CONFIG.lookbackDays + ALERT_CONFIG.maximumAgeDays) * dayMs -
            ALERT_CONFIG.candidateWindowHours * hourMs,
        ),
        until: now,
      });
      const breakouts: Breakout[] = found.map((breakout) => ({
        ...breakout,
        keys: keysOf.get(breakout.universeId) ?? [],
        classified: formats.get(breakout.universeId)?.classified ?? false,
      }));
      const pastAlerts = await readPastAlerts(
        db,
        new Date(now.getTime() - Math.max(ALERT_CONFIG.lookbackDays, ALERT_CONFIG.waveCooldownDays) * dayMs),
      );
      const decisions = decideAlerts({ breakouts, pastAlerts, now });

      if (decisions.length > 0) {
        const ids = [...new Set(decisions.flatMap((decision) => [decision.universeId, ...Object.values(decision.priors).flat()]))];
        const facts = await readCardFacts(db, ids, new Map(breakouts.map((breakout) => [breakout.universeId, breakout.crossedAt])));
        await recordAlerts(
          db,
          decisions.map((decision) => ({ decision, evidence: alertEvidence(decision, facts, keyGames), createdAt: now })),
        );
      }

      const unsent = await readUnsentAlerts(db);
      const classifiedAt = await readLastSuccessAt(db, "classify");
      const staleHours = staleClassificationHours(now, classifiedAt);
      const webhookUrl = dependencies.webhookUrl();
      let sent = 0;
      let failedPosts = 0;
      let classificationWarning: "sent" | "failed" | null = null;
      if (webhookUrl) {
        // The message is built inside the try: a bad stored evidence degrades the run like a failed post. After the
        // first failure the rest of the run stays unsent, so a backlog after a long outage does not hammer Discord or
        // reach the job timeout.
        let stopped = false;
        const attempt = async (build: () => Parameters<typeof postDiscord>[1], alerts: typeof unsent): Promise<void> => {
          if (stopped) return;
          try {
            await post(webhookUrl, build());
          } catch (error) {
            stopped = true;
            failedPosts += 1;
            // The kind of failure only: DiscordError text never holds the URL, and nothing else is copied.
            logger.error("A Discord alert was not sent", { kind: error instanceof DiscordError ? "discord" : "unexpected", alerts: alerts.length });
            return;
          }
          await markAlertsSent(db, alerts.map((alert) => alert.id), now);
          sent += alerts.length;
        };
        for (const alert of unsent.filter((entry) => entry.kind === "wave")) {
          await attempt(() => waveMessage(alert.evidence as AlertEvidence), [alert]);
        }
        const firstBreakouts = unsent.filter((entry) => entry.kind === "first_breakout");
        if (!stopped && firstBreakouts.length > 0 && digestDue(now, await readLastSentAt(db, "first_breakout"))) {
          await attempt(() => digestMessage(firstBreakouts.map((alert) => alert.evidence as AlertEvidence)), firstBreakouts);
        }
        if (!stopped && classifiedAt !== null && staleHours !== null) {
          // The run that sent the last warning is found by its stat. A run starts a few milliseconds off its slot, so
          // the window is half an interval short: the warning repeats at the same hour, not one run later each time.
          const since = new Date(
            now.getTime() - ALERT_CONFIG.classificationWarningRepeatHours * hourMs + (config.intervalMinutes / 2) * 60_000,
          );
          if ((await latestRunWithStat(db, "alerts", since, "classificationWarning", { value: "sent" })) === null) {
            try {
              await post(webhookUrl, classificationWarningMessage(classifiedAt, now));
              classificationWarning = "sent";
            } catch (error) {
              failedPosts += 1;
              classificationWarning = "failed";
              logger.error("The classification warning was not sent", { kind: error instanceof DiscordError ? "discord" : "unexpected" });
            }
          }
        }
      }

      const unsentAtEnd = unsent.length - sent;
      return {
        // Without a webhook nothing can be sent: any unsent alert is degraded. With one, only a failed post is.
        status: (webhookUrl ? failedPosts > 0 : unsentAtEnd > 0) ? "degraded" : "success",
        stats: {
          candidates: breakouts.filter((breakout) => breakout.crossedAt.getTime() > now.getTime() - ALERT_CONFIG.candidateWindowHours * hourMs).length,
          // The decisions of this run; recordAlerts skips one already stored, which only a concurrent run could cause.
          firstBreakouts: decisions.filter((decision) => decision.kind === "first_breakout").length,
          waves: decisions.filter((decision) => decision.kind === "wave").length,
          sent,
          unsent: unsentAtEnd,
          // Null while the classify job succeeds; the warning is "sent" or "failed" in the run that tried it.
          classificationStaleHours: staleHours,
          classificationWarning,
        },
      };
    },
  };
}
