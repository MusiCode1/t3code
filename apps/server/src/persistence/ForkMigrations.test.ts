import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import SandboxPermissions from "./ForkMigrations/001_SandboxPermissions.ts";
import PeerLinkGateway from "./ForkMigrations/002_PeerLinkGateway.ts";
import {
  BUILD_MIGRATION_HEAD,
  checkDatabaseFile,
  checkMigrationHistory,
  migrationManifest,
  runMigrations,
} from "./Migrations.ts";
import * as Sqlite from "./Sqlite.ts";

const state = JSON.stringify({
  grants: [
    {
      requestId: "a8b86bdc-f231-45d2-8e7c-114bbfc414a6",
      item: {
        itemId: "e4584281-b816-4146-9784-8e7dcb41ac52",
        spec: { type: "mount", path: "/example", access: "read", reason: "test" },
      },
      outcome: "next_turn",
    },
  ],
  lastResult: null,
  approvedBefore: true,
  attempts: [21],
});

const seedLegacy = Effect.fn("seedLegacy")(function* (id: number) {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: id - 1 });
  yield* sql`DROP TABLE IF EXISTS fork_sql_migrations`;
  yield* SandboxPermissions;
  yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${id}, 'SandboxPermissions')`;
  yield* sql`INSERT INTO sandbox_permissions VALUES ('existing', ${state}, 1)`;
});

const verifyUpgrade = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  assert.deepStrictEqual(
    yield* sql`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`.values,
    migrationManifest,
  );
  assert.deepStrictEqual(yield* sql`SELECT migration_id, name FROM fork_sql_migrations`.values, [
    [1, "SandboxPermissions"],
    [2, "PeerLinkGateway"],
  ]);
  assert.deepStrictEqual(yield* sql`SELECT * FROM sandbox_permissions`.values, [
    ["existing", state, 1],
  ]);
  assert.deepStrictEqual(
    yield* sql`SELECT name FROM sqlite_schema WHERE name IN (
      'idx_orch_command_receipts_sequence',
      'orchestration_v2_projection_nodes_parent_idx',
      'orchestration_v2_projection_nodes_provider_turn_idx',
      'orchestration_v2_projection_turn_items_provider_turn_idx'
    )`,
    [],
  );
  assert.deepStrictEqual(yield* sql`SELECT widget_id FROM home_widgets`, []);
  if (BUILD_MIGRATION_HEAD >= 150) {
    assert.lengthOf(
      yield* sql`SELECT 1 FROM sqlite_schema WHERE name = 'orchestration_v2_projection_threads_active_group_idx'`,
      1,
    );
  }
  yield* sql`PRAGMA query_only = ON`;
  assert.deepStrictEqual(yield* runMigrations(), []);
});

it("rejects collisions outside the exact legacy id and name pairs", () => {
  const rows = migrationManifest.map(([id, name]) => ({ id, name }));
  for (const row of [
    { id: 147, name: "SandboxPermissions" },
    { id: 148, name: "OtherFork" },
  ]) {
    const result = checkMigrationHistory(rows.map((item) => (item.id === row.id ? row : item)));
    assert.include(result.reason ?? "", row.name);
  }
});

it.effect.each([132, 136, 148, 150])(
  "releases legacy sandbox slot %i and applies the displaced upstream schema",
  (id) =>
    Effect.gen(function* () {
      yield* seedLegacy(id);
      yield* runMigrations();
      yield* verifyUpgrade;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("releases the legacy gateway slot and keeps each link's gateway", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedLegacy(150);
    yield* PeerLinkGateway;
    yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (151, 'PeerLinkGateway')`;
    yield* sql`
      INSERT INTO peer_environment_links (
        environment_id, secret_name, label, urls_json, access, linked_at, expires_at, gateway
      ) VALUES ('peer', 'secret', 'Peer', '[]', 'operate', '2026-01-01', '2027-01-01', 'cloudflare-access')
    `;
    yield* runMigrations();
    yield* verifyUpgrade;
    assert.deepStrictEqual(yield* sql`SELECT gateway FROM peer_environment_links`.values, [
      ["cloudflare-access"],
    ]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("rolls back interrupted repairs and retries without losing later history or grants", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedLegacy(150);
    yield* sql`DROP TABLE home_widgets`;
    yield* sql`UPDATE effect_sql_migrations SET name = 'SandboxPermissions' WHERE migration_id = 148`;
    yield* sql`
      CREATE TRIGGER interrupt_repair BEFORE DELETE ON effect_sql_migrations
      WHEN OLD.migration_id = 150 BEGIN SELECT RAISE(ABORT, 'interrupted'); END
    `;
    assert.isTrue(Exit.isFailure(yield* Effect.exit(runMigrations())));
    assert.deepStrictEqual(
      yield* sql`SELECT migration_id FROM effect_sql_migrations WHERE name = 'SandboxPermissions' ORDER BY migration_id`
        .values,
      [[148], [150]],
    );
    assert.deepStrictEqual(
      yield* sql`SELECT name FROM sqlite_schema WHERE name IN ('home_widgets', 'fork_sql_migrations')`,
      [],
    );
    yield* sql`DROP TRIGGER interrupt_repair`;
    yield* runMigrations();
    yield* verifyUpgrade;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("installs the fork on a fresh database and on an already current upstream database", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), "statev2.sqlite");
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      assert.deepStrictEqual(yield* sql`SELECT name FROM fork_sql_migrations`.values, [
        ["SandboxPermissions"],
        ["PeerLinkGateway"],
      ]);
      yield* sql`INSERT INTO fork_sql_migrations (migration_id, name) VALUES (999, 'UnknownFork')`;
      assert.isTrue(Exit.isFailure(yield* Effect.exit(runMigrations())));
      yield* sql`DROP TABLE sandbox_permissions`;
      yield* sql`DROP TABLE fork_sql_migrations`;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));
    yield* checkDatabaseFile(filename);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(yield* sql`SELECT thread_id FROM sandbox_permissions`, []);
      assert.deepStrictEqual(yield* sql`SELECT name FROM fork_sql_migrations`.values, [
        ["SandboxPermissions"],
        ["PeerLinkGateway"],
      ]);
    }).pipe(Effect.provide(Sqlite.layerFromPath(filename)));
  }).pipe(Effect.provide(NodeServices.layer)),
);
