// fork(environment-grouping)
import { deriveHomeProjectFilterModel } from "@t3tools/client-runtime/state/environment-grouping";
import { msg, mSource } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export {
  buildHomeProjectScopes,
  findHomeProjectScope,
  homeProjectDisplayNamesByKey,
  homeProjectIconFallbacksByKey,
  sortHomeProjectScopes,
  type HomeProjectScope,
  type HomeProjectSortOrder,
} from "@t3tools/client-runtime/state/home-project-scopes";

// fork(environment-grouping)
export function buildHomeProjectFilterModel(
  input: Parameters<typeof deriveHomeProjectFilterModel>[0],
  resolve: MessageResolver = mSource,
) {
  return deriveHomeProjectFilterModel(input, resolve, (project, environment) =>
    resolve(
      msg`${{ project: `\u2068${project}\u2069` }} · ${{ environment: `\u2068${environment}\u2069` }}`,
    ),
  );
}
