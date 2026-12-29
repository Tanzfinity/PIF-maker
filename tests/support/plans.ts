/**
 * Methods P and S of the charging specification (section 19.5), for the functions of options A and B: how often
 * PostgreSQL planned the query inside a function, and which plan it really used.
 */
import { Client } from 'pg';
import { expect } from 'vitest';

/** A connection of its own (as supabase_admin) whose nested statements are counted. */
export async function session<T>(connectionString: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString });
  await c.connect();
  try {
    await c.query(`set pg_stat_statements.track = 'all'; set pg_stat_statements.track_planning = on;`);
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** Counts from now on. `inside` is a part of the text of exactly one nested statement of this database. */
export async function plansOf(c: Client, inside: string) {
  const mine = `dbid = (select oid from pg_database where datname = current_database())`;
  await c.query(
    `select extensions.pg_stat_statements_reset(0, (select oid from pg_database where datname = current_database()), 0)`,
  );
  return {
    async counts() {
      const { rows } = await c.query(
        `select plans::int, calls::int from extensions.pg_stat_statements where not toplevel and query ilike $1 and ${mine}`,
        [`%${inside}%`],
      );
      expect(rows).toHaveLength(1);
      return rows[0] as { plans: number; calls: number };
    },
  };
}

export type Node = {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Index Cond'?: string;
  Plans?: Node[];
};
const flat = (n: Node): Node[] => [n, ...(n.Plans ?? []).flatMap(flat)];
/** The steps of the plan that PostgreSQL used for the statement with `inside` while `fn` ran. */
export async function nodesOf(c: Client, inside: string, fn: () => Promise<unknown>): Promise<Node[]> {
  const notices: string[] = [];
  const listen = (n: { message?: string }) => void notices.push(n.message ?? '');
  c.on('notice', listen);
  await c.query(`set client_min_messages = log; set auto_explain.log_min_duration = 0;
    set auto_explain.log_nested_statements = on; set auto_explain.log_format = 'json';`);
  await fn();
  await c.query(`reset client_min_messages; set auto_explain.log_min_duration = -1;`);
  c.off('notice', listen);
  const found = notices
    .filter((n) => n.includes(inside) && n.includes('"Plan"'))
    .map((n) => JSON.parse(n.slice(n.indexOf('{'))) as { Plan: Node });
  expect(found).toHaveLength(1);
  return flat(found[0].Plan).filter((n) => n['Relation Name'] ?? n['Index Name']);
}
