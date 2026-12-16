/**
 * The cron backstop's work (Stage 4.3). Every maintenance step runs on its own: a failing step is
 * logged with a code and never prevents the others or the drain. The drain budget counts from the
 * start of the tick (Stage 4.1).
 */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { drainJobs, type DrainResult } from './runner';
import { healthWarnings, queueHealth, type QueueHealth } from './health';
import { jobLog } from './log';

export type TickDeps = {
  db: SupabaseClient;
  startedAt: number;
  budgetSeconds: number;
  marginSeconds: number;
  worker: string;
  steps: Record<string, () => Promise<unknown>>;
  followUp?: () => Promise<unknown>;
  /** D57 review threshold for uploads waiting for a scan (SCAN_REVIEW_DAYS, default 7). */
  scanReviewDays?: number;
  renderCap?: number;
};

export type TickResult = DrainResult & {
  steps: Record<string, unknown>;
  failedSteps: string[];
  warnings: string[];
  health: QueueHealth | null;
};

export async function runTick(deps: TickDeps): Promise<TickResult> {
  const steps: Record<string, unknown> = {};
  const failedSteps: string[] = [];
  for (const [name, fn] of Object.entries(deps.steps)) {
    try {
      steps[name] = (await fn()) ?? null;
    } catch (e) {
      failedSteps.push(name);
      jobLog('tick_step_failed', { step: name, code: e instanceof Error ? e.name : 'unknown' });
    }
  }
  const drained = await drainJobs(deps.db, {
    worker: deps.worker,
    budgetSeconds: deps.budgetSeconds,
    marginSeconds: deps.marginSeconds,
    renderCap: deps.renderCap,
    startedAt: deps.startedAt,
    followUp: deps.followUp,
  });
  let health: QueueHealth | null = null;
  let warnings: string[] = [];
  try {
    health = await queueHealth(deps.db, deps.scanReviewDays);
    warnings = healthWarnings(health);
    for (const w of warnings) jobLog('queue_warning', { code: w });
  } catch (e) {
    failedSteps.push('health');
    jobLog('tick_step_failed', { step: 'health', code: e instanceof Error ? e.name : 'unknown' });
  }
  return { ...drained, steps, failedSteps, warnings, health };
}
