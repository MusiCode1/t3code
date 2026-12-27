import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  buildEnvironmentThreadSections,
  environmentScopedKey,
  moveEnvironmentInGroupingOrder,
  orderEnvironmentsForGrouping,
} from "./environmentGrouping.ts";

const alpha = {
  environmentId: EnvironmentId.make("alpha"),
  label: "Alpha",
  enabled: true,
  isConnected: true,
};
const beta = {
  environmentId: EnvironmentId.make("beta"),
  label: "Beta",
  enabled: true,
  isConnected: false,
};
const gamma = {
  environmentId: EnvironmentId.make("gamma"),
  label: "Gamma",
  enabled: true,
  isConnected: true,
};
const disabled = { ...gamma, environmentId: EnvironmentId.make("disabled"), enabled: false };
const unsupported = {
  ...gamma,
  environmentId: EnvironmentId.make("unsupported"),
  unsupportedReason: "unsupported protocol",
};
const missingId = EnvironmentId.make("missing");

const preferences = {
  enabled: true,
  selectedEnvironmentId: null,
  environmentOrder: [],
  collapsedEnvironmentIds: new Set<EnvironmentId>(),
};

describe("environment grouping", () => {
  it("uses saved order once per eligible ID and appends new environments in catalog order", () => {
    const catalog = [gamma, alpha, disabled, beta, unsupported, beta];
    expect(orderEnvironmentsForGrouping(catalog, [])).toEqual([gamma, alpha, beta]);
    expect(
      orderEnvironmentsForGrouping(catalog, [
        beta.environmentId,
        missingId,
        beta.environmentId,
        disabled.environmentId,
        unsupported.environmentId,
      ]),
    ).toEqual([beta, gamma, alpha]);
  });

  it("keeps loaded threads for a disconnected or collapsed environment with duplicate IDs across environments", () => {
    const repositoryKey = "example.com/team/repository";
    const alphaThread = { environmentId: alpha.environmentId, id: "shared", repositoryKey };
    const betaThread = { ...alphaThread, environmentId: beta.environmentId };
    const alphaNext = { ...alphaThread, id: "next" };
    const excluded = { ...alphaThread, environmentId: disabled.environmentId };
    const result = buildEnvironmentThreadSections({
      ...preferences,
      environments: [gamma, alpha, beta, disabled],
      environmentOrder: [beta.environmentId, alpha.environmentId],
      collapsedEnvironmentIds: new Set([beta.environmentId]),
      threads: [alphaThread, betaThread, excluded, alphaNext],
    });

    expect(result).toEqual({
      kind: "grouped",
      sections: [
        { environment: beta, collapsed: true, threads: [betaThread] },
        { environment: alpha, collapsed: false, threads: [alphaThread, alphaNext] },
        { environment: gamma, collapsed: false, threads: [] },
      ],
    });
    expect(environmentScopedKey(beta.environmentId, repositoryKey)).not.toBe(
      environmentScopedKey(alpha.environmentId, repositoryKey),
    );
    expect(environmentScopedKey(EnvironmentId.make("alpha:beta"), "repo")).not.toBe(
      environmentScopedKey(alpha.environmentId, "beta:repo"),
    );
  });

  it("keeps the saved position and collapse after a rename and reconnect", () => {
    const renamed = { ...beta, label: "Renamed", isConnected: true };
    expect(
      buildEnvironmentThreadSections({
        ...preferences,
        environments: [alpha, renamed],
        environmentOrder: [beta.environmentId],
        collapsedEnvironmentIds: new Set([beta.environmentId]),
        threads: [],
      }),
    ).toEqual({
      kind: "grouped",
      sections: [
        { environment: renamed, collapsed: true, threads: [] },
        { environment: alpha, collapsed: false, threads: [] },
      ],
    });
  });

  it.each([
    { environments: [alpha, disabled, unsupported] },
    { environments: [] },
    { environments: [alpha, beta], enabled: false },
    { environments: [alpha, beta], selectedEnvironmentId: beta.environmentId },
  ])("returns an explicit ungrouped result when grouping does not apply", (overrides) => {
    expect(
      buildEnvironmentThreadSections({
        ...preferences,
        threads: [],
        ...overrides,
      }),
    ).toEqual({ kind: "ungrouped" });
  });

  it("moves by one eligible environment in either direction and ignores invalid moves", () => {
    const environments = [alpha, disabled, beta, gamma];
    const environmentOrder = [beta.environmentId, missingId, beta.environmentId];
    const input = { environments, environmentOrder };
    const next = moveEnvironmentInGroupingOrder({
      ...input,
      environmentId: beta.environmentId,
      direction: "down",
    });
    expect(next).toEqual([alpha.environmentId, beta.environmentId, gamma.environmentId]);
    expect(
      moveEnvironmentInGroupingOrder({
        ...input,
        environmentOrder: next!,
        environmentId: beta.environmentId,
        direction: "up",
      }),
    ).toEqual([beta.environmentId, alpha.environmentId, gamma.environmentId]);
    expect(
      moveEnvironmentInGroupingOrder({
        ...input,
        environmentId: beta.environmentId,
        direction: "up",
      }),
    ).toBeNull();
    expect(
      moveEnvironmentInGroupingOrder({
        ...input,
        environmentId: gamma.environmentId,
        direction: "down",
      }),
    ).toBeNull();
    expect(
      moveEnvironmentInGroupingOrder({ ...input, environmentId: missingId, direction: "down" }),
    ).toBeNull();
    expect(environmentOrder).toEqual([beta.environmentId, missingId, beta.environmentId]);
  });
});
