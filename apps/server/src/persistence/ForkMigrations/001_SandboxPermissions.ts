import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS sandbox_permissions (
      thread_id TEXT PRIMARY KEY NOT NULL,
      state_json TEXT NOT NULL,
      awaiting_delivery INTEGER NOT NULL CHECK (awaiting_delivery IN (0, 1))
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS sandbox_permissions_awaiting_delivery
    ON sandbox_permissions (thread_id) WHERE awaiting_delivery = 1
  `;
});
