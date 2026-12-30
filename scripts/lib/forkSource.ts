import type * as Path from "effect/Path";
import ts from "typescript-legacy";

const forbidden = new Set([
  "Buffer",
  "Date",
  "Promise",
  "WebSocket",
  "XMLHttpRequest",
  "EventSource",
  "Worker",
  "clearInterval",
  "clearTimeout",
  "clearImmediate",
  "console",
  "crypto",
  "document",
  "fetch",
  "global",
  "globalThis",
  "localStorage",
  "sessionStorage",
  "navigator",
  "performance",
  "process",
  "require",
  "setImmediate",
  "setInterval",
  "setTimeout",
  "window",
  "self",
  "Deno",
  "Bun",
  "queueMicrotask",
  "requestAnimationFrame",
  "indexedDB",
  "eval",
  "Function",
]);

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
    return node.arguments[0] ?? node;
  }
}

function literal(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return literal(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literal(node.left);
    const right = literal(node.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
}

function isGlobalReference(node: ts.Identifier) {
  const parent = node.parent;
  if (
    (ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodDeclaration(parent)) &&
    parent.name === node
  )
    return false;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
  if (node.text !== "Math") return forbidden.has(node.text);
  // Only a known member can be distinguished from aliases such as const { random } = Math.
  if (ts.isPropertyAccessExpression(parent)) return parent.name.text === "random";
  if (ts.isElementAccessExpression(parent))
    return (literal(parent.argumentExpression) ?? "random") === "random";
  return true;
}

export function inspectSource(
  file: string,
  contents: string,
  core: boolean,
  onImport: (spec: string, reexport: boolean) => void,
  report: (message: string) => void,
) {
  const tree = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, core);
  const visit = (node: ts.Node) => {
    const specifier = moduleSpecifier(node);
    if (specifier) {
      const spec = literal(specifier);
      if (spec !== undefined) onImport(spec, ts.isExportDeclaration(node));
      else if (core) report("pure core uses an unresolved import");
    }
    if (core) {
      if (
        ts.isExpressionWithTypeArguments(node) &&
        (!ts.isHeritageClause(node.parent) ||
          (node.parent.token === ts.SyntaxKind.ExtendsKeyword &&
            ts.isClassLike(node.parent.parent)))
      ) {
        visit(node.expression);
        node.typeArguments?.forEach(visitType);
        return;
      }
      if (ts.isTypeNode(node) && !ts.isImportTypeNode(node)) {
        // Type positions can still contain nested import("...") references.
        ts.forEachChild(node, visitType);
        return;
      }
      if (ts.isIdentifier(node) && isGlobalReference(node)) report(`pure core uses ${node.text}`);
      if (
        node.kind === ts.SyntaxKind.AsyncKeyword ||
        ts.isAwaitExpression(node) ||
        (ts.isForOfStatement(node) && node.awaitModifier)
      ) {
        report("pure core uses async or await");
      }
    }
    ts.forEachChild(node, visit);
  };
  function visitType(node: ts.Node) {
    if (ts.isImportTypeNode(node)) visit(node);
    else ts.forEachChild(node, visitType);
  }
  visit(tree);
}

export function coreImportAllowed(
  spec: string,
  file: string,
  core: string,
  allowed: readonly string[],
  path: Path.Path,
) {
  const gateway = core.startsWith("packages/gateway-auth-");
  if (spec.startsWith(".")) {
    const target = path.join(path.dirname(file), spec).replaceAll("\\", "/");
    return (
      (target.startsWith(core + "/") && !/(^|\/)io(\/|\.|$)/.test(target)) || allowed.includes(spec)
    );
  }
  return gateway
    ? /^@t3tools\/gateway-auth-[^/]+\/core$/.test(spec)
    : /^@t3tools\/contracts\/[\w-]+$/.test(spec) || allowed.includes(spec);
}

// Use the importing project's paths and package exports, including pnpm workspace symlinks.
export function sourceResolver(root: string, path: Path.Path, files: ReadonlySet<string>) {
  const configs = new Map<string, ts.CompilerOptions>();
  const cache = ts.createModuleResolutionCache(root, (name) => name);
  return (file: string, spec: string) => {
    if (spec.startsWith(".")) {
      const local = path.join(path.dirname(file), spec).replaceAll("\\", "/");
      if (files.has(local)) return local;
    }
    const project = /^(?:apps|packages)\/[^/]+/.exec(file)?.[0] ?? "";
    let options = configs.get(project);
    if (!options) {
      const directory = path.join(root, project);
      const config = path.join(directory, "tsconfig.json");
      const json = ts.sys.fileExists(config)
        ? ts.readConfigFile(config, ts.sys.readFile).config
        : {};
      options = ts.parseJsonConfigFileContent(
        json,
        { ...ts.sys, readDirectory: () => [] },
        directory,
      ).options;
      options.moduleResolution = ts.ModuleResolutionKind.Bundler;
      configs.set(project, options);
    }
    const resolved = ts.resolveModuleName(
      spec,
      path.join(root, file),
      options,
      ts.sys,
      cache,
    ).resolvedModule;
    if (resolved) return path.relative(root, resolved.resolvedFileName).replaceAll("\\", "/");
    return spec.startsWith(".") || path.isAbsolute(spec)
      ? path.relative(root, path.resolve(root, path.dirname(file), spec)).replaceAll("\\", "/")
      : spec;
  };
}
