import { useRef, useState } from "react";
import { Button, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { createSpikeSession, mark } from "./session.ts";
import type { PlaybackState, Scenario, SessionMode, SpikeSession } from "./session.ts";

const initialStatus: PlaybackState = { playing: false, loaded: false, items: 0, index: 0 };
const scenarios: Record<Scenario, string> = {
  playlist: "Create three tracks (middle selected)",
  single: "Create single player",
  empty: "Create empty playlist",
};

export function BluetoothSpikeScreen() {
  const [mode, setMode] = useState<SessionMode>("basic");
  const [status, setStatus] = useState(initialStatus);
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const [busy, setBusy] = useState(false);
  const [cleared, setCleared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trial, setTrial] = useState(0);
  const [runId] = useState(() => Date.now().toString(36));
  const session = useRef<SpikeSession | null>(null);
  const pending = useRef(false);

  async function perform(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function create(next: Scenario) {
    return perform(async () => {
      if (session.current) return;
      session.current = await createSpikeSession(runId, mode, next, setStatus);
      setCleared(false);
      setScenario(next);
    });
  }

  const active = scenario !== null;
  const hasAudio = active && scenario !== "empty" && !cleared;

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.page}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.title}>Bluetooth media diagnostics</Text>
          <Text>Run {runId} · Native log tag T3BtSpike</Text>
          <Text style={styles.heading}>Session mode</Text>
          <View style={styles.buttons}>
            <Button
              title={mode === "basic" ? "Basic (selected)" : "Basic"}
              disabled={active || busy}
              onPress={() => setMode("basic")}
            />
            <Button
              title={mode === "lockscreen" ? "Lock screen (selected)" : "Lock screen"}
              disabled={active || busy}
              onPress={() => setMode("lockscreen")}
            />
          </View>
          <Text>
            {active ? `${mode} · ${scenario}${cleared ? " (cleared)" : ""}` : "No audio session"}
          </Text>
          {active ? (
            <Text>
              {status.playing ? "Playing" : status.loaded ? "Paused" : "Idle/loading"}
              {" · "}
              {status.items} items{" · "}index {status.index}
            </Text>
          ) : null}
          {(Object.keys(scenarios) as Scenario[]).map((next) => (
            <Button
              key={next}
              title={scenarios[next]}
              disabled={active || busy}
              onPress={() => void create(next)}
            />
          ))}
          <View style={styles.buttons}>
            <Button
              title="Play"
              disabled={!hasAudio || busy}
              onPress={() => void perform(async () => session.current?.play())}
            />
            <Button
              title="Pause"
              disabled={!hasAudio || busy}
              onPress={() => void perform(async () => session.current?.pause())}
            />
            <Button
              title="Reset position"
              disabled={!hasAudio || busy}
              onPress={() => void perform(async () => session.current?.resetPosition())}
            />
          </View>
          <Button
            title="Clear items (keep session)"
            disabled={!hasAudio || busy}
            onPress={() =>
              void perform(async () => {
                await session.current?.clear();
                setStatus(initialStatus);
                setCleared(true);
              })
            }
          />
          <Button
            title="Release session"
            disabled={!active || busy}
            onPress={() =>
              void perform(async () => {
                try {
                  await session.current?.release();
                } finally {
                  session.current = null;
                  setStatus(initialStatus);
                  setScenario(null);
                }
              })
            }
          />
          <Button
            title={`Mark trial ${trial + 1}`}
            disabled={busy}
            onPress={() =>
              void perform(async () => {
                const next = trial + 1;
                const label = `trial-${next}-${active ? `${mode}-${scenario}${cleared ? "-cleared" : ""}` : "no-session"}`;
                if (session.current) await session.current.markTrial(label);
                else await mark(runId, label);
                setTrial(next);
              })
            }
          />
          {error ? <Text accessibilityRole="alert">{error}</Text> : null}
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#fff" },
  content: { padding: 20, gap: 12 },
  title: { fontSize: 24, fontWeight: "700" },
  heading: { fontWeight: "600" },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
