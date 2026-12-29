#!/usr/bin/env node
/**
 * M3: turns the lines of lib/observability/generation-request.ts into a p95 per 15 minutes.
 * Reads one JSON object per line from standard input: { "timestamp": <ms or ISO>, "message": "<log line>" }.
 *   node scripts/generation-latency.mjs < exported-logs.ndjson
 * Reads only; sends nothing. See docs/operations/generation-monitoring.md.
 */
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

export const WINDOW_MS = 15 * 60_000;
export const MIN_REQUESTS = 20;

/** Nearest rank: the smallest recorded value that at least 95 % of all values do not exceed. */
export function p95(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil((95 * sorted.length) / 100) - 1];
}

/** One log record -> { at, durationMs, result, reason }, or null when it is another line. */
export function parseRecord(record) {
  try {
    const m = JSON.parse(record.message);
    if (m.source !== 'metrics' || m.event !== 'request_generation') return null;
    const at = typeof record.timestamp === 'number' ? record.timestamp : Date.parse(record.timestamp);
    if (!Number.isFinite(at) || !Number.isFinite(m.duration_ms)) return null;
    return { at, durationMs: m.duration_ms, result: m.result, reason: m.reason };
  } catch {
    return null;
  }
}

/**
 * Per window: the p95 over the single durations of ALL server instances together. Refused requests are left out
 * (most stop early and would hide slow ones); failed ones stay in, with the time after which they gave up.
 * Below 20 requests there is no p95 (null), not a small number.
 */
export function summarise(records) {
  const windows = new Map();
  for (const r of records) {
    const start = Math.floor(r.at / WINDOW_MS) * WINDOW_MS;
    if (!windows.has(start)) windows.set(start, []);
    windows.get(start).push(r);
  }
  return [...windows]
    .sort(([a], [b]) => a - b)
    .map(([start, rows]) => {
      const timed = rows.filter((r) => r.result !== 'refused').map((r) => r.durationMs);
      const count = (f) => rows.filter(f).length;
      return {
        window_start: new Date(start).toISOString(),
        requests: timed.length,
        p95_ms: timed.length >= MIN_REQUESTS ? p95(timed) : null,
        refused: count((r) => r.result === 'refused'),
        failed: count((r) => r.result === 'failed'),
        lock_timeouts: count((r) => r.reason === 'lock_timeout'),
        statement_timeouts: count((r) => r.reason === 'statement_timeout'),
      };
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const records = [];
  for await (const line of createInterface({ input: process.stdin })) {
    try {
      const r = parseRecord(JSON.parse(line));
      if (r) records.push(r);
    } catch {
      // Not a log record: skipped, never printed.
    }
  }
  for (const w of summarise(records)) console.log(JSON.stringify(w));
}
