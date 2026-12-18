#!/usr/bin/env python3
"""Stage 7.4b Option O-1, step 9 analysis (frozen protocol:
docs/reviews/milestone-7-stage-4b-option-o1-step9-protocol.md, O-4 section 3.1).

    python3 -I scripts/o1-step9/analyse.py <batch dir> <label a> <label b> [rounds=1,2,3] > out.md

Per scenario x mode x round and pooled over the rounds: n, p50, p95, mean for both sides; the
D-R3-4 checks (added p95 = p95(b) - p95(a) <= 5 ms AND relative p95 = added / p95(a) <= 25 %).
Pooled only: 10,000-resample bootstrap 95 % intervals of p95(b) - p95(a) and mean(b) - mean(a),
each side resampled independently with replacement, fixed seed. Percentile: nearest rank, as in
tests/migration/perf-rev3.test.ts. Every sample counts; nothing is removed.
Also writes <batch dir>/analysis-<a>-<b>.json with every number printed.
"""
import json, math, sys
import numpy as np

SEED = 20261218
RESAMPLES = 10_000
D, LA, LB = sys.argv[1], sys.argv[2], sys.argv[3]
ROUNDS = [int(r) for r in (sys.argv[4] if len(sys.argv) > 4 else '1,2,3').split(',')]


def pct(xs, p):
    a = sorted(xs)
    return a[min(len(a) - 1, max(0, math.ceil(p / 100 * len(a)) - 1))]


def pct_np(sorted_rows, p):
    n = sorted_rows.shape[1]
    return sorted_rows[:, min(n - 1, max(0, math.ceil(p / 100 * n) - 1))]


def load(label, mode, r):
    return json.load(open(f'{D}/{label}.{mode}.r{r}.json'))


def stats(xs):
    return {'n': len(xs), 'p50': pct(xs, 50), 'p95': pct(xs, 95), 'mean': sum(xs) / len(xs)}


def check(a, b):
    add = b['p95'] - a['p95']
    rel = 100 * add / a['p95']
    return {'added_p95_ms': add, 'relative_p95_pct': rel, 'abs_pass': add <= 5, 'rel_pass': rel <= 25}


rng = np.random.default_rng(SEED)


def boot(a, b):
    a, b = np.asarray(a), np.asarray(b)
    ra = np.sort(a[rng.integers(0, len(a), (RESAMPLES, len(a)))], axis=1)
    rb = np.sort(b[rng.integers(0, len(b), (RESAMPLES, len(b)))], axis=1)
    d95 = sorted((pct_np(rb, 95) - pct_np(ra, 95)).tolist())
    dmean = sorted((rb.mean(axis=1) - ra.mean(axis=1)).tolist())
    return {'p95_diff_ci95': [pct(d95, 2.5), pct(d95, 97.5)], 'mean_diff_ci95': [pct(dmean, 2.5), pct(dmean, 97.5)]}


out = {'labels': [LA, LB], 'rounds': ROUNDS, 'seed': SEED, 'resamples': RESAMPLES, 'results': {}}
fails = []
print(f'# {LB} against {LA} ({D})\n')
print(f'Bootstrap: {RESAMPLES} resamples per side, seed {SEED}. Percentile: nearest rank. No sample removed.\n')
for mode in ['single', 'concurrent']:
    for sc in ['renewal', 'first_sight']:
        rows, pa, pb = [], [], []
        for r in ROUNDS:
            A = load(LA, mode, r)['samples'][sc]
            B = load(LB, mode, r)['samples'][sc]
            pa += A
            pb += B
            rows.append((f'round {r}', A, B))
        rows.append(('pooled', pa, pb))
        res = {}
        print(f'## {mode} {sc}\n')
        print(f'| | n ({LA}/{LB}) | {LA} p50 | {LA} p95 | {LA} mean | {LB} p50 | {LB} p95 | {LB} mean | added p95 | relative p95 | ≤ 5 ms | ≤ 25 % |')
        print('|---|---|---|---|---|---|---|---|---|---|---|---|')
        for name, A, B in rows:
            sa, sb = stats(A), stats(B)
            c = check(sa, sb)
            res[name] = {LA: sa, LB: sb, **c}
            for k in ('abs_pass', 'rel_pass'):
                if not c[k]:
                    fails.append(f'{mode} {sc} {name} {k}')
            print(
                f"| {name} | {sa['n']}/{sb['n']} | {sa['p50']:.2f} | {sa['p95']:.2f} | {sa['mean']:.2f} | {sb['p50']:.2f} | {sb['p95']:.2f} | {sb['mean']:.2f} "
                f"| {c['added_p95_ms']:+.2f} | {c['relative_p95_pct']:+.1f} % | {'pass' if c['abs_pass'] else 'FAIL'} | {'pass' if c['rel_pass'] else 'FAIL'} |"
            )
        bt = boot(pa, pb)
        res['pooled']['bootstrap'] = bt
        print(
            f"\nPooled bootstrap 95 % interval: p95({LB}) − p95({LA}) [{bt['p95_diff_ci95'][0]:+.2f}, {bt['p95_diff_ci95'][1]:+.2f}] ms; "
            f"mean({LB}) − mean({LA}) [{bt['mean_diff_ci95'][0]:+.2f}, {bt['mean_diff_ci95'][1]:+.2f}] ms.\n"
        )
        out['results'][f'{mode}.{sc}'] = res

print('## Environment per batch\n')
print('| Batch | measured phase ms | host CPU busy % | event loop p50 / p95 / max ms | active backends p50/max | client backends max | reconciliation rows |')
print('|---|---|---|---|---|---|---|')
env = []
for r in ROUNDS:
    for mode in ['single', 'concurrent']:
        for label in ([LA, LB] if r % 2 == 1 else [LB, LA]):
            e = load(label, mode, r)
            a, el = e['pg_stat_activity'], e['event_loop_delay_ms']
            env.append({'round': r, 'mode': mode, 'label': label, 'measured_phase_ms': e['measured_phase_ms'], 'host_cpu_busy_pct': e['host_cpu_busy_pct'], 'event_loop_delay_ms': el, 'pg_stat_activity': {k: v for k, v in a.items() if k != 'states'}, 'reconciliation_rows': e['reconciliation_rows']})
            print(
                f"| r{r} {mode} {label} | {e['measured_phase_ms']} | {e['host_cpu_busy_pct']} | {el['p50']:.2f} / {el['p95']:.2f} / {el['max']:.1f} "
                f"| {a['active_backends']['p50']}/{a['active_backends']['max']} | {a['client_backends']['max']} | {e['reconciliation_rows']} |"
            )
out['environment'] = env
out['failed_checks'] = fails
total = 4 * (len(ROUNDS) + 1) * 2
print(f"\n**D-R3-4:** {total - len(fails)} of {total} individual limit checks pass ({4 * len(ROUNDS)} per-round and 4 pooled scenario checks, each with two limits).")
print('Failed: ' + (', '.join(fails) if fails else 'none') + '.')
json.dump(out, open(f'{D}/analysis-{LA}-{LB}.json', 'w'), indent=1)
