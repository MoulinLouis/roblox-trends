import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDatabase } from "./migrate";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "./test-database";

describe.skipIf(!hasTestDatabase)("v2 schema migrations", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase();
  });

  afterAll(async () => {
    await database?.drop();
  });

  it("creates the four hypertables", async () => {
    const result = await database.db.execute<{ hypertable_name: string }>(
      sql`select hypertable_name from timescaledb_information.hypertables order by 1`,
    );
    expect(result.rows.map((row) => row.hypertable_name)).toEqual([
      "census_observations",
      "chart_placements",
      "game_observations",
      "vote_observations",
    ]);
  });

  it("creates the continuous aggregates", async () => {
    const result = await database.db.execute<{ view_name: string }>(
      sql`select view_name from timescaledb_information.continuous_aggregates order by 1`,
    );
    expect(result.rows.map((row) => row.view_name)).toEqual(["census_hourly", "game_daily", "game_hourly"]);
  });

  it("serves unmaterialized observations through the hourly aggregate", async () => {
    await database.db.execute(sql`
      insert into game_observations (universe_id, observed_at, ccu, visits, favorites) values
        (1, '2026-10-20T14:00:00Z', 100, 1000, 10),
        (1, '2026-10-20T14:05:00Z', 300, 1100, 11),
        (1, '2026-10-20T14:10:00Z', 200, 1200, 12)
    `);
    const result = await database.db.execute<{ ccu_min: number; ccu_max: number; samples: string; visits_max: string }>(
      sql`select ccu_min, ccu_max, samples, visits_max from game_hourly where universe_id = 1`,
    );
    expect(result.rows).toEqual([{ ccu_min: 100, ccu_max: 300, samples: "3", visits_max: "1200" }]);
  });

  it("schedules compression, retention and refresh policies", async () => {
    const result = await database.db.execute<{ proc_name: string; jobs: number }>(sql`
      select proc_name, count(*)::int as jobs from timescaledb_information.jobs
      where job_id >= 1000 group by proc_name order by proc_name
    `);
    expect(result.rows).toEqual([
      { proc_name: "policy_compression", jobs: 6 },
      { proc_name: "policy_refresh_continuous_aggregate", jobs: 3 },
      { proc_name: "policy_retention", jobs: 2 },
    ]);
    const retention = await database.db.execute<{ drop_after: string }>(sql`
      select distinct config->>'drop_after' as drop_after from timescaledb_information.jobs where proc_name = 'policy_retention'
    `);
    expect(retention.rows).toEqual([{ drop_after: "365 days" }]);
    const paused = await database.db.execute<{ paused: boolean }>(
      sql`select bool_and(not scheduled) as paused from timescaledb_information.jobs where job_id >= 1000`,
    );
    expect(paused.rows).toEqual([{ paused: true }]);
  });

  it("compresses the hourly aggregates game by game and place by place, so one history is read without the others", async () => {
    const result = await database.db.execute<{ view_name: string; segmentby: string | null; orderby: string }>(sql`
      select a.view_name, s.segmentby, s.orderby
      from timescaledb_information.continuous_aggregates a
      join timescaledb_information.hypertable_columnstore_settings s
        on s.hypertable = format('%I.%I', a.materialization_hypertable_schema, a.materialization_hypertable_name)::regclass
      where a.view_name in ('census_hourly', 'game_hourly')
      order by a.view_name
    `);
    expect(result.rows).toEqual([
      { view_name: "census_hourly", segmentby: "place_id", orderby: "bucket" },
      { view_name: "game_hourly", segmentby: "universe_id", orderby: "bucket" },
    ]);
  });

  it("leaves free space in games pages for HOT updates", async () => {
    const result = await database.db.execute<{ options: string[] | null }>(
      sql`select reloptions as options from pg_class where oid = 'games'::regclass`,
    );
    expect(result.rows[0]?.options).toContain("fillfactor=80");
  });

  it("refuses to migrate a database that still holds v1 tables", async () => {
    const legacy = await createTestDatabase({ migrate: false });
    try {
      await legacy.db.execute(sql`create table snapshots (id integer)`);
      await expect(migrateDatabase(legacy.db)).rejects.toThrow(/v1/);
    } finally {
      await legacy.drop();
    }
  });
});
