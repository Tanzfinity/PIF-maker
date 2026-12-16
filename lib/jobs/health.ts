/**
 * Queue health (Stage 4.3): reads public.job_queue_health() (service role, read-only) and turns
 * it into warning codes for the log. No paid alerting (D47 open); the future Admin Console reads
 * the same function.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type QueueHealth = {
  generated_at: string;
  oldest_due: { kind: string; due: number; oldest_age_seconds: number }[];
  running_past_lease: { job_id: string; kind: string; attempts: number; overdue_seconds: number }[];
  retried_24h: { kind: string; code: string; jobs: number }[];
  dead_24h: { kind: string; code: string; jobs: number }[];
  held_reservations_over_30m: {
    reservation_id: string;
    generation_job_id: string | null;
    job_id: string | null;
    job_status: string | null;
    age_seconds: number;
  }[];
};

/** A due job older than this means the queue is not being drained (dispatch and cron both late). */
export const BACKLOG_WARN_SECONDS = 600;

export async function queueHealth(db: SupabaseClient): Promise<QueueHealth> {
  const { data, error } = await db.rpc('job_queue_health');
  if (error) throw new Error(`job_queue_health: ${error.code ?? 'unknown'}`);
  return data as QueueHealth;
}

export function healthWarnings(h: QueueHealth): string[] {
  const out: string[] = [];
  if (h.oldest_due.some((d) => d.oldest_age_seconds > BACKLOG_WARN_SECONDS)) out.push('QUEUE_BACKLOG');
  if (h.running_past_lease.length) out.push('LEASE_OVERDUE');
  if (h.dead_24h.length) out.push('JOBS_DEAD_24H');
  if (h.held_reservations_over_30m.length) out.push('RESERVATIONS_HELD_30M');
  return out;
}
