const { withMainApplication } = require("expo/config-plugins");

const lifecycle = /^([ \t]*)ApplicationLifecycleDispatcher\.onApplicationCreate\(this\)$/m;
const install = "expo.modules.t3accesshandoff.GatewayTransportPackage.installTransport(this)";

module.exports = function withGatewayTransport(config) {
  return withMainApplication(config, (nextConfig) => {
    const { contents, language } = nextConfig.modResults;
    if (language !== "kt" || !lifecycle.test(contents)) {
      throw new Error("withGatewayTransport requires the Expo Kotlin application lifecycle call.");
    }
    if (!contents.includes(install)) {
      nextConfig.modResults.contents = contents.replace(
        lifecycle,
        (call, indent) => `${call}\n${indent}${install}`,
      );
    }
    return nextConfig;
  });
};
