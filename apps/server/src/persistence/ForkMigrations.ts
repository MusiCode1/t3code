import type * as NodeSqlite from "node:sqlite";

import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import type * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";
import * as SqlClient from "effect/sql/SqlClient";

import SandboxPermissions from "./ForkMigrations/001_SandboxPermissions.ts";
import PeerLinkGateway from "./ForkMigrations/002_PeerLinkGateway.ts";

type Row = { readonly id: number; readonly name: string };
type Entry = readonly [
  number,
  string,
  () => Promise<{
    default: Effect.Effect<unknown, SqlError.SqlError | Schema.SchemaError, SqlClient.SqlClient>;
  }>,
];

const legacyIds = new Map([
  ["SandboxPermissions", new Set([132, 136, 148, 150])],
  ["PeerLinkGateway", new Set([151])],
]);
const isLegacy = (row: Row) => legacyIds.get(row.name)?.has(row.id) === true;

// The official migrator starts after the highest recorded id. A collision inside the
// history needs an explicit repair, but trailing fork rows can just release their slots.
function trailingLegacyIds(rows: ReadonlyArray<Row>) {
  const ids = new Set<number>();
  for (let index = rows.length - 1; index > 0; index--) {
    const row = rows[index]!;
    if (!isLegacy(row) || rows[index - 1]!.id !== row.id - 1) break;
    ids.add(row.id);
  }
  return ids;
}

export function upstreamHistory(rows: ReadonlyArray<Row>, names: ReadonlyMap<number, string>) {
  if (!rows.some(isLegacy)) return rows;
  const trailing = trailingLegacyIds(rows);
  return rows.flatMap((row) => {
    if (!isLegacy(row)) return row;
    if (trailing.has(row.id)) return [];
    return { id: row.id, name: names.get(row.id) ?? row.name };
  });
}

const table = "fork_sql_migrations";
const entries = [
  [1, "SandboxPermissions", Effect.succeed({ default: SandboxPermissions })],
  // fork(peer-link-gateway): persist the route, without shared service credentials.
  [2, "PeerLinkGateway", Effect.succeed({ default: PeerLinkGateway })],
] as const;
const loader: Migrator.Loader<never> = Effect.succeed(entries);
const migrate = Migrator.make({})({ table, loader });

function historyError(history: ReadonlyArray<Row>) {
  if (history.some(({ id, name }, i) => entries[i]?.[0] !== id || entries[i]?.[1] !== name)) {
    return new Migrator.MigrationError({
      kind: "BadState",
      message: "This build does not support the recorded fork migration history.",
    });
  }
}

export function preflight(db: NodeSqlite.DatabaseSync) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table))
    return;
  return historyError(
    db
      .prepare("SELECT migration_id, name FROM fork_sql_migrations ORDER BY migration_id")
      .all()
      .map((row) => ({ id: Number(row.migration_id), name: String(row.name) })),
  );
}

export const prepare = Effect.fn("ForkMigrations.prepare")(function* (
  rows: ReadonlyArray<Row>,
  upstream: ReadonlyArray<Entry>,
  throughId?: number,
) {
  const legacy = rows.some(isLegacy);
  const target = legacy ? rows.at(-1)?.id : upstream.at(-1)?.[0];
  if (throughId !== undefined && throughId < (target ?? 0)) return;
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ${table}`;
  // Fork migrations alter upstream tables, so they run once the upstream schema is current.
  const pending = { repair: repair(upstream), migrate };
  if (tables.length === 0) return pending;
  const history = yield* sql<Row>`
    SELECT migration_id AS id, name FROM ${sql(table)} ORDER BY migration_id
  `;
  const error = historyError(history);
  if (error) return yield* error;
  return history.length < entries.length || legacy ? pending : undefined;
});

const repair = Effect.fn("ForkMigrations.repair")(function* (entries: ReadonlyArray<Entry>) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const repaired: Array<readonly [number, string]> = [];
      const tables = yield* sql`
        SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'effect_sql_migrations'
      `;
      if (tables.length === 0) return repaired;
      const rows = yield* sql<Row>`
        SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      const trailing = trailingLegacyIds(rows);
      for (const row of rows.filter(isLegacy)) {
        if (trailing.has(row.id)) {
          yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = ${row.id}`;
          continue;
        }
        const entry = entries.find(([id]) => id === row.id);
        if (!entry) {
          return yield* new Migrator.MigrationError({
            kind: "BadState",
            message: `Missing upstream migration ${row.id}.`,
          });
        }
        const migration = yield* Effect.promise(entry[2]);
        yield* migration.default.pipe(
          Effect.mapError(
            (cause) =>
              new Migrator.MigrationError({
                kind: "Failed",
                message: `Failed to restore upstream migration ${row.id}_${entry[1]}.`,
                cause,
              }),
          ),
        );
        yield* sql`UPDATE effect_sql_migrations SET name = ${entry[1]} WHERE migration_id = ${row.id}`;
        repaired.push([row.id, entry[1]]);
      }
      return repaired;
    }),
  );
});
