import * as NodeWS from "@effect/platform-node/NodeWS";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

class BunSmokeError extends Schema.TaggedError<BunSmokeError>()("BunSmokeError", {
  message: Schema.String,
}) {}

const smokeBunServer = Effect.fn("smokeBunServer")(function* (
  origin: string,
  cwd: string,
  token: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // An unknown OAuth client renders this raw server template even on a fresh install.
  const template = yield* fs.readFileString(
    path.resolve(import.meta.dirname, "../../apps/server/src/auth/mcpOAuthError.raw.html"),
  );
  const [before, after] = template.split("__description__");
  const response = yield* HttpClient.get(`${origin}/oauth/mcp/authorize`);
  const body = yield* response.text;
  if (
    response.status !== 400 ||
    !before ||
    !after ||
    !body.startsWith(before) ||
    !body.endsWith(after) ||
    body.includes("__description__")
  ) {
    return yield* new BunSmokeError({
      message: `Expected embedded mcpOAuthError.raw.html, got HTTP ${response.status}`,
    });
  }

  const { ticket } = yield* HttpClient.execute(
    HttpClientRequest.post(`${origin}/api/auth/websocket-ticket`).pipe(
      HttpClientRequest.bearerToken(token),
    ),
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ ticket: Schema.String }))),
  );
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(
          `${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`,
        ),
      ),
      Layer.provide(RpcSerialization.layerJson),
      Layer.provide(NodeWS.layerWebSocketConstructor),
    ),
  );
  const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
  const target = { threadId: "aot-smoke", terminalId: "term-1" };
  const opened = yield* client["terminal.open"]({
    ...target,
    cwd,
    cols: 80,
    rows: 24,
    env: { T3CODE_TERMINAL_SHELL: "/bin/sh" },
  });
  if (opened.status !== "running" || !opened.pid) {
    return yield* new BunSmokeError({ message: opened.error ?? "PTY did not start" });
  }
  // Ask the kernel for the grid. A successful resize RPC alone does not prove that the PTY changed.
  const readSize = () => client["terminal.write"]({ ...target, data: "/usr/bin/stty size\r" });
  yield* readSize();
  let output = "";
  let resized = false;
  let sentExit = false;
  let exitCode: number | null = null;
  yield* client["terminal.observe"](target).pipe(
    Stream.runForEachWhile(
      Effect.fn(function* (event) {
        if (event.type === "error") return yield* new BunSmokeError({ message: event.message });
        if (event.type === "exited") {
          exitCode = event.exitCode;
          return false;
        }
        if (event.type === "snapshot") output = event.snapshot.history;
        if (event.type === "output") output += event.data;
        if (!resized && /\b24 80\r?\n/.test(output)) {
          resized = true;
          yield* client["terminal.resize"]({ ...target, cols: 101, rows: 33 });
          yield* readSize();
        } else if (resized && !sentExit && /\b33 101\r?\n/.test(output)) {
          sentExit = true;
          yield* client["terminal.write"]({ ...target, data: "exit 37\r" });
        }
        return event.type !== "closed";
      }),
    ),
  );
  if (!sentExit || exitCode !== 37) {
    return yield* new BunSmokeError({
      message: `Unexpected PTY exit ${String(exitCode)} after ${output}`,
    });
  }
  yield* Effect.log(
    "[cli-smoke] Embedded mcpOAuthError.raw.html and PTY spawn, output, resize (80x24 to 101x33), exit 37 passed.",
  );
});

export const smokeBunArchive = Effect.fn("smokeBunArchive")(function* (
  { port, home, contentDir, pid }: { port: number; home: string; contentDir: string; pid: number },
  runExecutable: typeof import("../smoke-cli-archive.ts").runExecutable,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (
    (yield* fs.realPath(`/proc/${pid}/exe`)) !== (yield* fs.realPath(path.join(contentDir, "bun")))
  ) {
    return yield* new BunSmokeError({
      message: "Expected the server to run under the archived Bun executable",
    });
  }
  const issued = yield* runExecutable(
    path.join(contentDir, "t3"),
    ["auth", "session", "issue", "--base-dir", home, "--token-only"],
    contentDir,
  ).pipe(Effect.timeout("15 seconds"));
  if (issued.exitCode !== 0 || !issued.stdout.trim()) {
    return yield* new BunSmokeError({
      message: `Could not issue isolated smoke session: ${issued.stderr}`,
    });
  }
  yield* smokeBunServer(`http://127.0.0.1:${port}`, home, issued.stdout.trim()).pipe(
    Effect.scoped,
    Effect.timeout("20 seconds"),
  );
});
