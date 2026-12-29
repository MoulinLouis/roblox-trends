import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDatabase } from "./migrate";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "./test-database";

const journal = JSON.parse(readFileSync(new URL("../../drizzle/meta/_journal.json", import.meta.url), "utf8")) as {
  entries: { tag: string }[];
};

// Every deployment runs `npm run db:migrate`, so a database that is already up to date must come out unchanged.
describe.skipIf(!hasTestDatabase)("migration runs", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase({ migrate: false });
  });

  afterAll(async () => {
    await database?.drop();
  });

  async function appliedMigrations() {
    const result = await database.db.execute<{ id: number; hash: string; created_at: string }>(
      sql`select id, hash, created_at from drizzle.__drizzle_migrations order by id`,
    );
    return result.rows;
  }

  // The columns of every table and view, and the TimescaleDB policies: a migration applied twice would add jobs.
  async function schemaObjects() {
    const columns = await database.db.execute<{ table_name: string; column_name: string; data_type: string }>(sql`
      select table_name, column_name, data_type from information_schema.columns
      where table_schema = 'public' order by table_name, column_name
    `);
    const jobs = await database.db.execute<{ proc_name: string; hypertable_name: string | null }>(sql`
      select proc_name, hypertable_name from timescaledb_information.jobs
      where job_id >= 1000 order by proc_name, hypertable_name
    `);
    return { columns: columns.rows, jobs: jobs.rows };
  }

  it("applies every migration once and changes nothing when run again", async () => {
    await migrateDatabase(database.db);
    const applied = await appliedMigrations();
    expect(applied).toHaveLength(journal.entries.length);
    const schema = await schemaObjects();

    await expect(migrateDatabase(database.db)).resolves.toBeUndefined();

    expect(await appliedMigrations()).toEqual(applied);
    expect(await schemaObjects()).toEqual(schema);
  });
});

// Production compressed its hourly aggregates for two months before migration 0020 changed how: the chunks compressed
// the old way must be rewritten too, or their history stays slow to read.
describe.skipIf(!hasTestDatabase)("migration 0020 on a database with compressed hourly chunks", () => {
  let database: TestDatabase;
  let folder: string;

  beforeAll(async () => {
    database = await createTestDatabase({ migrate: false });
    // The migrations before 0020, in a folder of their own.
    folder = mkdtempSync(join(tmpdir(), "radar-migrations-"));
    cpSync(fileURLToPath(new URL("../../drizzle", import.meta.url)), folder, { recursive: true });
    const before = journal.entries.filter((entry) => entry.tag < "0020");
    expect(before).toHaveLength(20);
    writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: before }));
    await migrate(database.db, { migrationsFolder: folder });
  });

  afterAll(async () => {
    if (folder) rmSync(folder, { recursive: true });
    await database?.drop();
  });

  // The layout of every compressed chunk of an hourly aggregate.
  async function chunkLayouts(view: string) {
    const result = await database.db.execute<{ segmentby: string | null; orderby: string }>(sql`
      select s.segmentby, s.orderby
      from timescaledb_information.continuous_aggregates a
      join timescaledb_information.chunk_columnstore_settings s
        on s.hypertable = format('%I.%I', a.materialization_hypertable_schema, a.materialization_hypertable_name)::regclass
      where a.view_name = ${view}
    `);
    return result.rows;
  }

  async function rows(view: string) {
    return (await database.db.execute(sql.raw(`select * from ${view} order by 1, 2`))).rows;
  }

  it("rewrites them game by game and place by place, and keeps every row", async () => {
    await database.db.execute(sql`
      insert into game_observations (universe_id, observed_at, ccu, visits, favorites)
      select u, t, u * 10 + extract(hour from t)::int, 1000, 10
      from generate_series(1, 3) u, generate_series('2026-09-01T00:00:00Z'::timestamptz, '2026-09-25T00:00:00Z', '1 hour') t
    `);
    await database.db.execute(sql`
      insert into census_observations (place_id, observed_at, ccu)
      select p, t, p * 10 + extract(hour from t)::int
      from generate_series(1, 3) p, generate_series('2026-09-01T00:00:00Z'::timestamptz, '2026-09-25T00:00:00Z', '1 hour') t
    `);
    const views = ["game_hourly", "census_hourly"];
    for (const view of views) {
      await database.db.execute(sql.raw(`call refresh_continuous_aggregate('${view}', null, null)`));
      await database.db.execute(sql.raw(`select compress_chunk(c) from show_chunks('${view}', older_than => '2026-09-24'::timestamptz) c`));
    }
    const before = { games: await rows("game_hourly"), places: await rows("census_hourly") };
    const compressed = { games: (await chunkLayouts("game_hourly")).length, places: (await chunkLayouts("census_hourly")).length };
    expect(compressed.games).toBeGreaterThan(1);
    expect(compressed.places).toBeGreaterThan(1);

    await migrateDatabase(database.db);

    expect(await chunkLayouts("game_hourly")).toEqual(Array(compressed.games).fill({ segmentby: "universe_id", orderby: "bucket" }));
    expect(await chunkLayouts("census_hourly")).toEqual(Array(compressed.places).fill({ segmentby: "place_id", orderby: "bucket" }));
    expect({ games: await rows("game_hourly"), places: await rows("census_hourly") }).toEqual(before);
  });
});
