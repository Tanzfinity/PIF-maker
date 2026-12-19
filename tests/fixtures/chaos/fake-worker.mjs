// Stand-in for tests/chaos/worker.ts in the harness unit tests (Stage 4 follow-up S4-04). It never
// touches a database; FAKE_MODE chooses how it ends.
const result = (extra = {}) => JSON.stringify({ processed: 2, succeeded: 1, failed: 1, maxRssKb: 1000, ...extra });
const mode = process.env.FAKE_MODE;
switch (mode) {
  case 'ok':
    process.stdout.write(result() + '\n');
    break;
  case 'ok-nonzero':
    process.stdout.write(result() + '\n');
    process.exitCode = 2;
    break;
  case 'none':
    break;
  case 'garbage':
    process.stdout.write('{"processed": 2, "succeeded"\n');
    break;
  case 'bad-counters':
    process.stdout.write(JSON.stringify({ processed: 1, succeeded: 1, failed: 1 }) + '\n');
    break;
  case 'exit3':
    process.stderr.write('Error: boom\n');
    process.exit(3);
    break;
  case 'sigterm':
    process.kill(process.pid, 'SIGTERM');
    setInterval(() => {}, 1000);
    break;
  case 'hang':
    setInterval(() => {}, 1000);
    break;
  case 'stderr-flood':
    process.stderr.write('x'.repeat(100_000) + ' secret sk_test_abcdefghijklmnop end\n');
    process.stdout.write(result() + '\n');
    break;
  case 'unreported':
    for (const [event, id] of [
      ['complete_failed', 'job-a'],
      ['fail_stale_lease', 'job-b'],
    ])
      process.stderr.write(JSON.stringify({ source: 'jobs', event, job_id: id, kind: 'noop', code: 'PGRST' }) + '\n');
    process.stderr.write(JSON.stringify({ source: 'jobs', event: 'claim_failed', code: 'X' }) + '\n');
    process.stdout.write(result({ processed: 3, succeeded: 1, failed: 1, unreported: 2 }) + '\n');
    break;
  default:
    throw new Error(`unknown FAKE_MODE ${mode}`);
}
