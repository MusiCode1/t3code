import { appAtomRegistry } from "../../state/atom-registry";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { homeListFilterEnvironments } from "./home-list-filter-menu";
import { buildHomeProjectFilterModel } from "./homeThreadList";

export function resolveHomeNewTaskProjectScope(
  input: Omit<
    Parameters<typeof buildHomeProjectFilterModel>[0],
    "threads" | "environments" | "grouped"
  >,
  environments: Parameters<typeof homeListFilterEnvironments>[0],
) {
  return buildHomeProjectFilterModel({
    ...input,
    threads: [],
    environments: homeListFilterEnvironments(
      environments,
      appAtomRegistry.get(threadListEnvironmentsAtom).machineByEnvironmentId,
    ),
    grouped: false,
  }).selected;
}
