/**
 * WP3, migration 3930: direct violations of INV-1 to INV-8, written by the database owner (T-20 to T-33 of the
 * approved specification §13.2). Every case breaks one rule and names the index or check that refused it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asAnon,
  asService,
  asUser,
  claimJob,
  hash,
  pool,
  runGeneration,
  setGenerationEnabled,
  sql,
  svc,
} from './helpers';
import {
  ask,
  attemptStatus,
  blocked,
  insertAttempt,
  insertReservation,
  insertVersion,
  jobOf,
  make,
  owner,
  reconciled,
  refusal,
  scene,
  usedCredits,
  type Scene,
} from '@/tests/support/charging';

beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

const refusedBy = async (constraint: string, p: Promise<unknown>) =>
  expect(await refusal(p)).toMatchObject({ code: '23505', constraint });
const INV7 = /^CHARGE_INVARIANT: INV-7/;
const INV8 = /^CHARGE_INVARIANT: INV-8/;
const message = async (p: Promise<unknown>) => (await refusal(p)).message;
/** A paid version made by hand: its attempt and its used credit, all consistent. */
async function paid(
  c: Parameters<typeof insertVersion>[0],
  s: Scene,
  major: number,
  content: string,
  material: string,
) {
  const v = await insertVersion(c, s, { major, content, material });
  const r = await insertReservation(c, s, v, 'consumed');
  await insertAttempt(c, s, v, { reservation: r, status: 'succeeded' });
  return v;
}
const generate = (c: Parameters<typeof insertVersion>[0], v: string) =>
  c.query(`update public.pif_versions set generated_at = now() where id = $1`, [v]);

describe('indexes and keys', () => {
  it('T-20 INV-1: one active version attempt per PIF, on any version', async () => {
    const s = await scene(1);
    const a = await ask(s, 'c', 'm');
    await refusedBy(
      'generation_jobs_one_active_version_attempt',
      owner(async (c) => insertAttempt(c, s, await insertVersion(c, s, { major: 2 }))),
    );
    await runGeneration(a.generation_job_id);
    // Ended attempts, and new copies, are not counted.
    await owner(async (c) => {
      await insertAttempt(c, s, await insertVersion(c, s, { major: 3 }), { status: 'dead' });
      await insertAttempt(c, s, await insertVersion(c, s, { major: 4 }));
      await insertAttempt(c, s, a.version_id, { kind: 'rerender' });
    });
  });

  it('T-20 INV-1: also for two owner connections at the same time', async () => {
    const s = await scene(1);
    const [v1, v2] = await owner(async (c) => [
      await insertVersion(c, s, { major: 1 }),
      await insertVersion(c, s, { major: 2 }),
    ]);
    const first = await pool.connect();
    try {
      await first.query('begin');
      await insertAttempt(first, s, v1);
      const second = refusedBy(
        'generation_jobs_one_active_version_attempt',
        owner((c) => insertAttempt(c, s, v2)),
      );
      await blocked(first);
      await first.query('commit');
      await second;
    } finally {
      first.release(true); // closed, so that nothing stays open after a failure
    }
  });

  it('T-21 INV-2: an attempt names the PIF of its version', async () => {
    const s = await scene(1);
    const other = await scene(0, s.u);
    const v = await owner((c) => insertVersion(c, s, { major: 1 }));
    expect(await refusal(owner((c) => insertAttempt(c, s, v, { rec: other.rec })))).toMatchObject({
      code: '23503',
      constraint: 'generation_jobs_version_record_fkey',
    });
  });

  it('T-22, T-23 INV-3: details are paid for once per PIF, by a credit or a correction', async () => {
    const s = await scene(1);
    const a = await make(s, 'c', 'm');
    await refusedBy(
      'pif_versions_details_paid_once',
      owner(async (c) => generate(c, await paid(c, s, 2, 'c2', 'm'))),
    );
    await refusedBy(
      'pif_versions_details_paid_once',
      owner(async (c) =>
        generate(
          c,
          await insertVersion(c, s, {
            major: 1,
            minor: 1,
            content: 'c3',
            material: 'm',
            charge: 'free_correction',
            base: a.version_id,
          }),
        ),
      ),
    );
    // A minor version repeats paid details, and a failed one pays for nothing.
    await owner(async (c) => {
      const minor = { major: 1, material: 'm', charge: 'free_minor_revision', base: a.version_id } as const;
      await insertVersion(c, s, { ...minor, minor: 2, generated: true });
      await insertVersion(c, s, { major: 3, material: 'm' });
    });
  });

  it('T-24 INV-4: one generated version per content; failed ones may repeat it', async () => {
    const s = await scene(1);
    const a = await make(s, 'c', 'm');
    const minor = (n: number) =>
      ({ major: 1, minor: n, content: 'x', material: 'm', charge: 'free_minor_revision', base: a.version_id }) as const;
    await owner(async (c) => {
      await insertVersion(c, s, { ...minor(1), generated: true });
      await insertVersion(c, s, minor(2));
      await insertVersion(c, s, minor(3));
    });
    await refusedBy(
      'pif_versions_content_generated_once',
      owner((c) => insertVersion(c, s, { ...minor(4), generated: true })),
    );
  });

  it.each([
    ['held', 'consumed'],
    ['consumed', 'consumed'],
    ['held', 'held'],
  ] as const)('T-25 INV-5: %s and %s for one version', async (x, y) => {
    const s = await scene(1);
    await refusedBy(
      'credit_reservations_one_live_per_version',
      owner(async (c) => {
        const v = await insertVersion(c, s, { major: 1 });
        await insertReservation(c, s, v, 'released');
        await insertReservation(c, s, v, x);
        await insertReservation(c, s, v, y);
      }),
    );
  });
});

describe('T-26 INV-6: the identity of an attempt never changes', () => {
  it('refuses every identity field, and allows its progress', async () => {
    const s = await scene(1);
    const other = await scene(1);
    const a = await ask(s, 'c', 'm');
    const x = await ask(other, 'c', 'm');
    const version2 = await owner((c) => insertVersion(c, s, { major: 2 }));
    const set = (assignment: string, value: unknown) =>
      sql(
        `update public.generation_jobs set ${assignment} where id = $1`,
        [a.generation_job_id, value].slice(0, value === undefined ? 1 : 2),
      );
    const { reservation_id: otherCredit } = (
      await sql<{ reservation_id: string }>(`select reservation_id from public.generation_jobs where id = $1`, [
        x.generation_job_id,
      ])
    )[0];
    for (const [column, value] of [
      ['organisation_id', other.u.orgId],
      ['pif_record_id', other.rec],
      ['pif_version_id', version2],
      ['reservation_id', otherCredit],
      ['idempotency_key', 'other'],
      ['request_fingerprint', hash('other')],
    ])
      expect(await message(set(`${column} = $2`, value)), column).toMatch(/^ATTEMPT_IDENTITY/);
    expect(await message(set(`kind = 'rerender'`, undefined))).toMatch(/^ATTEMPT_IDENTITY/);
    expect(await message(set(`reservation_id = null`, undefined))).toMatch(/^ATTEMPT_IDENTITY/);
    await set(
      `status = 'running', attempt_count = 1, error_code = 'X', completed_at = null, requested_by = null`,
      undefined,
    );
    await set(`status = 'queued', pif_record_id = pif_record_id`, undefined);
    await runGeneration(a.generation_job_id);
    await runGeneration(x.generation_job_id);
  });
});

describe('INV-7 and INV-8: checked when the transaction ends', () => {
  it('T-27 a paid version is not generated without a used credit; no PDF record stays', async () => {
    const s = await scene(1);
    const v = await owner((c) => insertVersion(c, s, { major: 1 }));
    expect(await message(owner((c) => generate(c, v)))).toMatch(INV7);
    // A credit that is only held is not enough, although its version, attempt and reservation belong together.
    // Refused as a whole, so nothing of it stays in the books.
    const h = await scene(1);
    expect(
      await message(
        owner(async (c) => {
          const hv = await insertVersion(c, h, { major: 1 });
          await insertAttempt(c, h, hv, { reservation: await insertReservation(c, h, hv, 'held') });
          await c.query('set constraints all immediate'); // accepted until here
          await c.query('set constraints all deferred');
          await generate(c, hv);
        }),
      ),
    ).toMatch(INV7);
    // Stage 1, X2: through the real commit, with an attempt that lost its credit link.
    const t = await scene(1);
    const tv = await owner((c) => insertVersion(c, t, { major: 1 }));
    const jobId = randomUUID();
    const gen = await owner(async (c) => {
      const g = await insertAttempt(c, t, tv);
      await c.query(
        `insert into public.jobs (id, kind, organisation_id, payload, idempotency_key)
         values ($1, 'pif_generation', $2, jsonb_build_object('generation_job_id', $3::uuid), $4)`,
        [jobId, t.u.orgId, g, `t_${randomUUID()}`],
      );
      await c.query(`update public.generation_jobs set job_id = $2 where id = $1`, [g, jobId]);
      return g;
    });
    const j = await claimJob(jobId);
    expect(
      await message(svc('commit_generation', [gen, j.lease_token, `t/${randomUUID()}.pdf`, hash('p'), 10, '{}'])),
    ).toMatch(INV7);
    expect(await sql(`select 1 from public.pif_documents where pif_version_id = $1`, [tv])).toEqual([]);
    await svc('fail_job', [jobId, j.lease_token, 'COMMIT_FAILED', 'x', false]);
  });

  const free = async (c: Parameters<typeof insertVersion>[0], s: Scene, base: string, generated: boolean) =>
    insertVersion(c, s, { major: 1, minor: 1, charge: 'free_minor_revision', base, generated });
  const without = (table: string, trigger: string) => `alter table public.${table} disable trigger ${trigger}`;

  it('T-28 a free version is not generated with a used credit: each check refuses it alone', async () => {
    const s = await scene(1);
    const { version_id: base } = await make(s, 'c', 'm');
    const violate = (off?: string[]) =>
      owner(async (c) => {
        for (const x of off ?? []) await c.query(x);
        const v = await free(c, s, base, true);
        const r = await insertReservation(c, s, v, 'consumed');
        await insertAttempt(c, s, v, { reservation: r, status: 'succeeded' });
        await c.query('set constraints all immediate');
      });
    expect(await message(violate())).toMatch(/^CHARGE_INVARIANT: INV-[78]/);
    expect(await message(violate([without('credit_reservations', 'credit_reservations_live_credit')]))).toMatch(INV7);
    expect(await message(violate([without('pif_versions', 'pif_versions_generated_charge')]))).toMatch(INV8);
  });

  it('T-29 a credit is not used for a version that is not generated', async () => {
    const s = await scene(1);
    expect(await message(owner((c) => paid(c, s, 1, 'c', 'm')))).toMatch(INV8);
  });

  it('T-30 a credit is not reserved without its attempt, or for a free version', async () => {
    const s = await scene(1);
    expect(
      await message(owner(async (c) => insertReservation(c, s, await insertVersion(c, s, { major: 1 }), 'held'))),
    ).toMatch(INV8);
    // An attempt of the version, but not with this credit.
    expect(
      await message(
        owner(async (c) => {
          const v = await insertVersion(c, s, { major: 1 });
          await insertReservation(c, s, v, 'held');
          await insertAttempt(c, s, v);
        }),
      ),
    ).toMatch(INV8);
    const { version_id: base } = await make(s, 'c', 'm');
    expect(
      await message(
        owner(async (c) => {
          const v = await free(c, s, base, false);
          await insertAttempt(c, s, v, { reservation: await insertReservation(c, s, v, 'held') });
        }),
      ),
    ).toMatch(INV8);
    // Reserved and returned in one transaction: the current rows count.
    await owner(async (c) => {
      const r = await insertReservation(c, s, await insertVersion(c, s, { major: 7 }), 'held');
      await c.query(`update public.credit_reservations set status = 'released', settled_at = now() where id = $1`, [r]);
    });
  });

  it('T-30a a credit cannot be held for the version of another organisation', async () => {
    const s = await scene(1);
    const other = await scene(1);
    const v = await owner((c) => insertVersion(c, other, { major: 1 }));
    expect(await refusal(owner((c) => insertReservation(c, s, v, 'held')))).toMatchObject({
      code: '23503',
      constraint: 'credit_reservations_pif_version_id_organisation_id_fkey',
    });
  });

  it('T-30b, T-30c a used credit is not returned or deleted while its paid version is generated', async () => {
    const s = await scene(1);
    const a = await make(s, 'c', 'm');
    expect(
      await message(
        sql(`update public.credit_reservations set status = 'released' where pif_version_id = $1`, [a.version_id]),
      ),
    ).toMatch(INV7);
    expect(
      (await refusal(sql(`delete from public.credit_reservations where pif_version_id = $1`, [a.version_id]))).code,
    ).toBe('23503');
    // Alone: a used credit that no ledger row and no attempt refers to.
    const t = await scene(1);
    expect(
      await message(
        owner(async (c) => {
          await c.query(without('credit_reservations', 'credit_reservations_live_credit'));
          const v = await insertVersion(c, t, { major: 1 });
          const r = await insertReservation(c, t, v, 'consumed');
          await insertAttempt(c, t, v, { status: 'succeeded' });
          await generate(c, v);
          await c.query('set constraints all immediate');
          await c.query('set constraints all deferred');
          await c.query(`delete from public.credit_reservations where id = $1`, [r]);
        }),
      ),
    ).toMatch(INV7);
    // Moved to another version.
    const u = await scene(5);
    const b = await make(u, 'c', 'm');
    const free = await insertVersion(pool, u, { major: 9 });
    expect(
      await message(
        sql(`update public.credit_reservations set pif_version_id = $2 where pif_version_id = $1`, [
          b.version_id,
          free,
        ]),
      ),
    ).toMatch(/^CHARGE_INVARIANT/);
  });
});

it('T-31, T-125, T-155 the service role, customers and visitors cannot write these tables or call the owner functions', async () => {
  const s = await scene(1);
  const a = await make(s, 'c', 'm');
  for (const statement of [
    `insert into public.generation_jobs (organisation_id, pif_version_id, idempotency_key) values ('${s.u.orgId}', '${a.version_id}', 'x')`,
    `update public.generation_jobs set reservation_id = null`,
    `update public.pif_versions set generated_at = now()`,
    `insert into public.credit_reservations (organisation_id) values ('${s.u.orgId}')`,
    `update public.credit_reservations set status = 'released'`,
    `delete from public.credit_reservations`,
    `select app.next_credit_source('${s.u.orgId}')`,
    `select app.classify_generation('${s.rec}', '', '', '[]')`,
    `select app.start_generation_job('${s.u.orgId}', null, '${a.version_id}', '${s.rec}', 'version', null, 'x', null)`,
    `select app.current_cpsr('${s.rec}')`,
  ]) {
    expect(await refusal(asService((c) => c.query(statement))), statement).toMatchObject({ code: '42501' });
    expect(await refusal(asUser(s.u.userId, (c) => c.query(statement))), statement).toMatchObject({ code: '42501' });
    expect(await refusal(asAnon((c) => c.query(statement))), statement).toMatchObject({ code: '42501' });
  }
});

it('T-155 only the new parameter list of start_generation_job exists', async () => {
  expect(
    await sql(
      `select pg_get_function_identity_arguments(oid) as args from pg_proc
        where pronamespace = 'app'::regnamespace and proname = 'start_generation_job'`,
    ),
  ).toEqual([
    {
      args: 'p_org uuid, p_actor uuid, p_version uuid, p_record uuid, p_kind generation_kind, p_reservation uuid, p_key text, p_fingerprint text',
    },
  ]);
});

describe('what protects a request without the removed repeated reads (O4-2, O4-3)', () => {
  /** A credit with its attempt for version `v`, on this connection. */
  const credit = async (c: Parameters<typeof insertVersion>[0], s: Scene, v: string, status: 'held' | 'consumed') =>
    insertAttempt(c, s, v, { reservation: await insertReservation(c, s, v, status), status: 'dead' });
  const twice = 'credit_reservations_one_live_per_version';

  it('T-152 a version never gets a second credit, or one before it exists', async () => {
    const s = await scene(1);
    for (const status of ['held', 'consumed'] as const)
      await refusedBy(
        twice,
        owner(async (c) => {
          const v = await insertVersion(c, s, { major: 1 });
          await credit(c, s, v, 'held');
          await credit(c, s, v, status);
        }),
      );
    const missing = { code: '23503', constraint: 'credit_reservations_pif_version_id_organisation_id_fkey' };
    expect(await refusal(owner((c) => insertReservation(c, s, randomUUID(), 'held')))).toMatchObject(missing);
    // Two connections: for a version that is not saved yet, and then both for the saved one.
    const [a, b] = [await pool.connect(), await pool.connect()];
    try {
      await a.query('begin');
      const v = await insertVersion(a, s, { major: 2 });
      expect(await refusal(insertReservation(b, s, v, 'held'))).toMatchObject(missing);
      await a.query('commit');
      await a.query('begin');
      await credit(a, s, v, 'held');
      const second = refusal(insertReservation(b, s, v, 'held'));
      await blocked(a);
      await a.query('commit');
      expect(await second).toMatchObject({ code: '23505', constraint: twice });
    } finally {
      a.release(true);
      b.release(true);
      // A held credit without a ledger row would disturb every later comparison of the books.
      await sql(
        `update public.credit_reservations set status = 'released', settled_at = now()
          where organisation_id = $1 and status = 'held'`,
        [s.u.orgId],
      );
    }
  });

  it('T-153 an attempt cannot be started for a PIF that is not the one of its version', async () => {
    const s = await scene();
    const sibling = await scene(0, s.u);
    const stranger = await scene(0);
    const v = await insertVersion(pool, s, { major: 1 });
    const start = (rec: string | null) =>
      refusal(
        sql(`select app.start_generation_job($1, $2, $3, $4, 'version', null, $5, null)`, [
          s.u.orgId,
          s.u.userId,
          v,
          rec,
          `t_${randomUUID()}`,
        ]),
      );
    for (const rec of [sibling.rec, stranger.rec])
      expect(await start(rec)).toMatchObject({ code: '23503', constraint: 'generation_jobs_version_record_fkey' });
    expect((await start(null)).code).toBe('23502');
  });

  it('T-165 INV-8: the attempt with the credit must belong to the version of the credit', async () => {
    const s = await scene(1);
    expect(
      await message(
        owner(async (c) => {
          const v = await insertVersion(c, s, { major: 1 });
          const other = await insertVersion(c, s, { major: 2 });
          await insertAttempt(c, s, other, { reservation: await insertReservation(c, s, v, 'held'), status: 'dead' });
        }),
      ),
    ).toMatch(INV8);
  });
});

describe('known limits, recorded and not corrected here', () => {
  const secondJob = (s: Scene, genId: string) =>
    svc<string>('enqueue_job', [
      'pif_generation',
      s.u.orgId,
      JSON.stringify({ generation_job_id: genId }),
      `second:${randomUUID()}`,
      null,
      1,
      45,
    ]);

  it('T-32 a second queue job that fails ends the running attempt without a charge', async () => {
    const s = await scene(1);
    const a = await ask(s, 'c', 'm');
    const real = await claimJob(await jobOf(a.generation_job_id));
    const extra = await secondJob(s, a.generation_job_id);
    const j = await claimJob(extra);
    await svc('fail_job', [extra, j.lease_token, 'X', 'x', false]);
    expect(await attemptStatus(a.generation_job_id)).toBe('dead');
    await refusal(
      svc('commit_generation', [a.generation_job_id, real.lease_token, `t/${randomUUID()}.pdf`, hash('p'), 10, '{}']),
    );
    await svc('fail_job', [real.id, real.lease_token, 'COMMIT_FAILED', 'x', false]);
    expect(await usedCredits(s.u.orgId)).toBe(0);
  });

  it('T-33 a second queue job for an ended attempt makes the claim fail while another version is active', async () => {
    const s = await scene(5);
    const a = await make(s, 'c', 'm', 'fatal');
    const b = await ask(s, 'c2', 'm');
    const extra = await secondJob(s, a.generation_job_id);
    try {
      expect(await refusal(claimJob(extra))).toMatchObject({ code: '23505' });
    } finally {
      await sql(`update public.jobs set status = 'cancelled' where id = $1`, [extra]);
    }
    await runGeneration(b.generation_job_id);
    await reconciled(s.u.orgId);
  });
});
