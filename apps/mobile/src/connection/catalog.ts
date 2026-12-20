import { createEnvironmentCatalogAtoms } from "@t3tools/client-runtime/state/connections";

import { connectionAtomRuntime } from "./runtime";
// fork(gateway-auth): Read the saved origins after catalog writes before forgetting credentials.
import { removeEnvironment, removeRoute } from "./gateway/routeRemoval";

export const environmentCatalog = {
  ...createEnvironmentCatalogAtoms(connectionAtomRuntime),
  remove: removeEnvironment,
  removeRoute,
};
