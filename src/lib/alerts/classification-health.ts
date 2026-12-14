import { ALERT_CONFIG } from "../config";

const HOUR_MS = 60 * 60 * 1_000;

// The whole hours since the classify job last succeeded, once they reach classificationStaleHours; null before that,
// and null when the job never succeeded: a radar whose classification was never started has nothing to warn about.
export function staleClassificationHours(
  now: Date,
  lastSuccessAt: Date | null,
  config: { classificationStaleHours: number } = ALERT_CONFIG,
): number | null {
  if (lastSuccessAt === null) return null;
  const hours = Math.floor((now.getTime() - lastSuccessAt.getTime()) / HOUR_MS);
  return hours >= config.classificationStaleHours ? hours : null;
}
