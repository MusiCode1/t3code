import { useNavigation } from "@react-navigation/native";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react-native";
import { Platform } from "react-native";

import { ListActionRow } from "../../components/ui/ListActionRow";
import { rememberReadingEnvironment } from "../read-aloud/readingEnvironment";
import { useVoiceCatalogSettings } from "../read-aloud/voiceCatalogSettings";
import { SettingsSection } from "./components/SettingsSection";

export function ProjectVoiceSection(props: {
  readonly members: ReadonlyArray<EnvironmentProject>;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentProject["environmentId"];
    readonly label: string;
  }>;
}) {
  const gt = useGT();
  if (Platform.OS !== "android") return null;
  return (
    <SettingsSection title={gt`Read-aloud voice`}>
      {props.members.map((member) => (
        <ProjectVoiceRow
          key={`${member.environmentId}:${member.id}`}
          member={member}
          environment={
            props.environments.find((entry) => entry.environmentId === member.environmentId)?.label
          }
        />
      ))}
    </SettingsSection>
  );
}

function ProjectVoiceRow(props: {
  readonly member: EnvironmentProject;
  readonly environment: string | undefined;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { member } = props;
  const { projectSelection } = useVoiceCatalogSettings(member.environmentId, member.id);
  return (
    <ListActionRow
      label={props.environment ?? gt`Environment`}
      detail={projectSelection ? gt`Project voice` : gt`Same as environment`}
      onPress={() => {
        rememberReadingEnvironment(member.environmentId, member.id);
        navigation.navigate("SettingsVoice", { section: "reading" });
      }}
    />
  );
}
