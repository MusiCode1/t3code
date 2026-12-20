// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Static source inspection, outside application runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import ts from "typescript-legacy";

const root = NodePath.resolve(import.meta.dirname, "..");
const { $androidTransports, $wiring, ...manifest } = JSON.parse(
  NodeFS.readFileSync(NodePath.resolve(root, "scripts/gateway-auth-hooks.json"), "utf8"),
) as Record<string, string> & {
  $wiring: Record<string, string>;
  $androidTransports: {
    covered: Record<string, string>;
    uncovered: Record<string, string>;
  };
};
const files = NodeChildProcess.execFileSync(
  "git",
  ["ls-files", "-c", "-o", "--exclude-standard", "-z"],
  {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  },
)
  .split("\0")
  .filter((file) => /\.[cm]?[jt]sx?$/.test(file));

const gatewayPackage = /^packages\/gateway-auth-[^/]+\//;
const pureCore = /^packages\/gateway-auth-[^/]+\/src\/core\//;
const gatewayImport = /^@t3tools\/gateway-auth-/;
const appPackages = new Set(
  NodeFS.readdirSync(NodePath.join(root, "apps"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => NodePath.join(root, "apps", entry.name, "package.json"))
    .filter((file) => NodeFS.existsSync(file))
    .map((file) => (JSON.parse(NodeFS.readFileSync(file, "utf8")) as { name: string }).name),
);
const forbiddenCoreNames = new Set([
  "Buffer",
  "Date",
  "Promise",
  "WebSocket",
  "XMLHttpRequest",
  "clearInterval",
  "clearTimeout",
  "console",
  "crypto",
  "document",
  "fetch",
  "globalThis",
  "performance",
  "process",
  "require",
  "setImmediate",
  "setInterval",
  "setTimeout",
  "window",
]);

const seenHooks = new Set<string>();
const failures: string[] = [];

for (const paths of [$androidTransports.covered, $androidTransports.uncovered]) {
  for (const [file, reason] of Object.entries(paths)) {
    if (!NodeFS.existsSync(NodePath.resolve(root, file)) || reason.trim() === "") {
      failures.push(`${file}: invalid Android gateway transport entry`);
    }
  }
}

for (const [file, reason] of Object.entries($wiring)) {
  const fullPath = NodePath.resolve(root, file);
  if (
    !NodeFS.existsSync(fullPath) ||
    !NodeFS.readFileSync(fullPath, "utf8").includes("// fork(gateway-auth):") ||
    reason.trim() === ""
  ) {
    failures.push(`${file}: invalid gateway wiring entry`);
  }
}

function moduleSpecifier(node: ts.Node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))
  ) {
    return node.arguments[0];
  }
}

for (const file of files) {
  const fullPath = NodePath.resolve(root, file);
  let contents: string;
  try {
    contents = NodeFS.readFileSync(fullPath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
    throw error;
  }

  const isGatewayPackage = gatewayPackage.test(file);
  const isCore = pureCore.test(file);
  if (!isGatewayPackage && !contents.includes("gateway-auth-")) continue;

  function report(message: string) {
    failures.push(`${file}: ${message}`);
  }

  function visit(node: ts.Node) {
    const specifier = moduleSpecifier(node);
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const spec = specifier.text;
      const target =
        spec.startsWith(".") || NodePath.isAbsolute(spec)
          ? NodePath.relative(root, NodePath.resolve(NodePath.dirname(fullPath), spec))
          : spec;
      const packageName = spec
        .split("/")
        .slice(0, spec.startsWith("@") ? 2 : 1)
        .join("/");

      if (isGatewayPackage && (target.startsWith("apps/") || appPackages.has(packageName))) {
        report(`gateway package imports application code from ${spec}`);
      }

      if (!isGatewayPackage && (gatewayImport.test(spec) || gatewayPackage.test(target))) {
        seenHooks.add(file);
        if (!Object.hasOwn(manifest, file) || !contents.includes("// fork(gateway-auth):")) {
          report(`gateway import is missing a manifest entry or marker: ${spec}`);
        }
      }

      if (isCore && !pureCore.test(target) && !/^@t3tools\/gateway-auth-[^/]+\/core$/.test(spec)) {
        report(`pure core imports a module outside the core: ${spec}`);
      }
    }

    if (
      isCore &&
      ((ts.isIdentifier(node) && forbiddenCoreNames.has(node.text)) ||
        node.kind === ts.SyntaxKind.AsyncKeyword ||
        ts.isAwaitExpression(node) ||
        (ts.isPropertyAccessExpression(node) &&
          node.expression.getText() === "Math" &&
          node.name.text === "random"))
    ) {
      report(`pure core uses ${node.getText()}`);
    }

    ts.forEachChild(node, visit);
  }

  visit(ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true));
}

for (const file of Object.keys(manifest)) {
  if (!seenHooks.has(file)) failures.push(`${file}: stale manifest entry`);
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Gateway auth boundaries passed (${seenHooks.size} application files).`);
}
