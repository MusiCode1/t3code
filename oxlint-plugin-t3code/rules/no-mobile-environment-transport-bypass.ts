import { defineRule, type ESTree } from "@oxlint/plugins";

const transports = new Set(["fetch", "WebSocket", "XMLHttpRequest", "downloadFileAsync"]);

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Route React Native environment requests through gateway-aware transports.",
    },
  },
  create(context) {
    const message = "Use the mobile gateway transport for environment network requests.";

    const check = ({ callee }: ESTree.CallExpression | ESTree.NewExpression) => {
      const target = callee.type === "MemberExpression" ? callee.property : callee;
      const name =
        target.type === "Identifier"
          ? target.name
          : target.type === "Literal"
            ? target.value
            : null;
      if (typeof name === "string" && transports.has(name))
        context.report({ node: target, message });
    };

    return {
      CallExpression: check,
      NewExpression: check,
      ImportDeclaration(node) {
        if (node.source.value === "expo/fetch") context.report({ node: node.source, message });
      },
      ImportExpression(node) {
        if (node.source.type === "Literal" && node.source.value === "expo/fetch") {
          context.report({ node: node.source, message });
        }
      },
    };
  },
});
