import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Databases that ran this as upstream migration 151 already have the column and its values.
  const columns = yield* sql`
    SELECT 1 FROM pragma_table_info('peer_environment_links') WHERE name = 'gateway'
  `;
  if (columns.length > 0) return;
  yield* sql`
    ALTER TABLE peer_environment_links ADD COLUMN gateway TEXT NOT NULL DEFAULT 'direct'
      CHECK (gateway IN ('direct', 'cloudflare-access'))
  `;
});
