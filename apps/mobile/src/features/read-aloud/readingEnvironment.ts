import type { EnvironmentId } from "@t3tools/contracts";

let lastEnvironment: EnvironmentId | undefined;

export function rememberReadingEnvironment(id: EnvironmentId) {
  lastEnvironment = id;
}

export function recentReadingEnvironment() {
  return lastEnvironment;
}
