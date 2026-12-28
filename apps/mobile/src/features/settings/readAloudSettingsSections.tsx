import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import type { ReactNode } from "react";
import { ListSection } from "../../components/ui/ListSection";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import type { PlaybackOptions } from "../read-aloud/voiceCatalogSelection";

export type ReadAloudSectionSource = {
  environmentId: EnvironmentId;
  selection: Pick<ReadAloudSettings, "provider" | "voice" | "model"> | undefined;
  saveSelection: (selection: Pick<ReadAloudSettings, "provider" | "voice" | "model">) => void;
  savePlayback: (patch: Partial<PlaybackOptions>) => void;
  providerLabel: string;
  cloudChoices: {
    title: string;
    rows: ReadonlyArray<{ key: string; label: string; selected: boolean; choose: () => void }>;
  };
  cloudEditor: ReactNode;
  disabled: boolean;
};

export type ReadAloudSectionProps = { environmentSource?: ReadAloudSectionSource };

export function sectionSettings(
  legacy: ReadAloudSettings,
  environmentSource?: ReadAloudSectionSource,
) {
  return environmentSource
    ? {
        ...legacy,
        provider: "off" as const,
        voice: "",
        model: "",
        ...environmentSource.selection,
        environmentId: environmentSource.environmentId,
      }
    : legacy;
}

export function saveSectionChange(
  environmentSource: ReadAloudSectionSource,
  settings: ReadAloudSettings,
  patch: Partial<ReadAloudSettings>,
) {
  if (patch.provider !== undefined || patch.model !== undefined || patch.voice !== undefined) {
    environmentSource.saveSelection({
      provider: patch.provider ?? settings.provider,
      model: patch.model ?? settings.model,
      voice: patch.voice ?? settings.voice,
    });
    return;
  }
  environmentSource.savePlayback(patch);
}

export function CloudChoices({
  source: environmentSource,
  close,
}: {
  source: ReadAloudSectionSource;
  close: () => void;
}) {
  return (
    <ListSection title={environmentSource.cloudChoices.title}>
      {environmentSource.cloudChoices.rows.map(({ key, label, selected, choose }) => (
        <ListChoiceRow
          key={key}
          label={label}
          selected={selected}
          onPress={() => {
            close();
            choose();
          }}
        />
      ))}
    </ListSection>
  );
}
