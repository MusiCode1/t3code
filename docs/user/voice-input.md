# Voice input

Dictate into the composer, citation comments, diff/file annotations, PR comments, and desktop browser annotations. Transcripts land in your draft for review—nothing is sent to an agent until you submit.

## Send a recording

Turn on **Settings → Voice → Raw audio** on this device to record a message for a model that accepts audio. Press **Send** while recording to stop and send in one step. To review the recording first, press **Stop**. You can remove it or keep typing. When you send, your text and recording go together in one message. The recording skips transcription and transcript cleanup. Once sent, it stays in the thread for playback.

Dictation is the default. It still applies to other editors and models that don’t advertise audio support. You can also attach an existing `.wav` or `.m4a` file.

- With a ChatGPT sharing connection, Codex uses dictation even when **Raw audio** is on. With a Codex CLI connection, you can send recordings to models that support audio.
- [Antigravity](./providers-antigravity.md#skills-and-attachments) supports WAV and other audio formats up to 20 MiB per file.
- [ACP Registry and local ACP agents](./providers-acp.md) that advertise audio prompts receive up to 10 MiB of WAV audio per message. If FFmpeg is available on the host, T3 Code can convert AAC recordings in M4A files to WAV within that limit. Other files remain available by path.

## Choose where audio goes

These destinations apply to dictation. With **Raw audio**, the recording can upload to the thread’s environment as soon as it’s attached. The agent receives it when you send the message.

- **Web and desktop**: When T3 Code runs on the computer you are using (the desktop app, or a browser on `localhost`), the first microphone press picks that computer, downloads its speech model once, and keeps your audio there. Anywhere else, the microphone opens **Settings → Voice → Transcribe with** until you choose a destination, which is also where you change it:
  - **On this Mac (Apple Speech)** (macOS 26+ desktop): Transcribes locally on your Mac (silence filtering and filler removal unavailable; dictionary applies only with cleanup enabled).
  - **A connected environment**: Sends audio over your authenticated connection to transcribe locally on that host and discards the audio. Never silently fails over to another host.
  - **Cloud providers (OpenAI, Grok Voice Transcribe, OpenRouter, ElevenLabs, Gemini)**: Configure an API key (or [secret reference](./secrets.md)) on an environment to forward recordings to that provider. For OpenRouter you can choose **Sign in with OpenRouter** instead of pasting a key. Dictation starts on a default OpenRouter model; each user can pick another from its live STT catalog in **Settings → Voice**, and T3 Code requests zero data retention. Gemini uses its own key here, separate from the Gemini key for reading aloud.
- **Mobile (iOS and Android)**: Transcribes on-device by default (iOS 26+ or Android 12+ with compatible Google speech services; first use may download a speech model, then works offline). To transcribe on a paired environment or cloud provider instead, configure **Settings → Voice → Transcribe on**. Keep T3 Code open while dictating on Android.

When a client sends an M4A recording for local transcription, the host needs FFmpeg on its PATH to decode it. Cloud dictation can forward M4A without FFmpeg.

## Where settings live

To hide the microphone and disable the shortcut, open **Settings → Voice**. On web and desktop, set **Transcribe with** to **Off** and turn off **Raw audio**. If you leave **Raw audio** on, you can still record for supported models. On mobile, turning off **Enable dictation** disables both modes. Read aloud stays available.

**Settings → Voice** shows what most people change: **Transcribe with**, the model in use (with a **Download** button if it isn't on disk yet), **Language**, **Your dictionary**, **Clean up transcripts**, and **Raw audio** (off by default). Everything else is under **Advanced**: Microphone, Recognition, Models, the project dictionary, and cleanup options. Settings search opens **Advanced** for you.

## Set up a local transcription model

The **Model** line downloads the selected model. To pick another, open **Advanced → Models**, filter by language, download a model, and select **Use model** (reuses matching files from Handy or the Hugging Face cache, or link an existing file via **Use existing**—Core ML/ONNX/MLX builds aren't supported).

- **Advanced → Recognition**: Configure GPU/CPU (**Auto** falls back to CPU once on GPU error), idle unload timeout, and **Streaming transcription** (transcribes while you record so the text is ready sooner; turn it off if your machine falls behind).
- **Unload now** in **Advanced → Recognition** (on mobile, **Settings → Voice → Advanced → Model memory**) frees the loaded model from memory while the engine is idle. The model stays downloaded and selected. Hovering over or focusing the microphone, or returning to a mobile composer, can load it again before you record. Choose **Immediately** to skip automatic preloading.

## Dictate and shortcuts

- You can keep typing, paste text, or mention files in the chat composer while you dictate. Cancelling dictation keeps your edits.
- Press the microphone button or `mod+shift+d` to start (`Esc` discards; max recording length: **5 minutes**). While you record, the microphone becomes **Stop**: press it or the shortcut again to put the transcript in your draft without sending.
- Configure tap vs. hold behavior in **Settings → Voice → Advanced → Dictation shortcut** (**Auto**, **Hold**, or **Toggle**), or remap the chord in [Keybindings](./keybindings.md).
- Pressing **Send** (or Save/Comment/Submit) while recording finishes transcription and submits automatically.

## Record with a headset, remote, or car button

On Android, open **Settings → Voice → Primary button** and press the button you want to use. While a thread is reading aloud, press it once to record and again to send. In a live call, it mutes and unmutes you. With floating voice controls, you can also use it with the screen off or another app open. Android may send the button to a music player instead.

Check **Recording button during music** under **Settings → Voice**. Full access requires a separate Android system grant and lets T3 receive media buttons even with the screen off. With basic access, Android may send the button to your music player. For screen-on access, tap the row and enable **Share phone with T3** in Android accessibility settings. This lets the service see key presses while ready to record or recording. It intercepts only the assigned recording button. Some remotes bypass accessibility, especially with the screen off. The floating controls still work without key filtering.

Without full access, starting another player while recording can send the next button press to that player. Check that the recording ended and use the on-screen send button if it is still running.

To let the agent access apps, tap the phone icon in the thread or use the floating window. Enabling the accessibility service alone does not share your apps. The colored icon indicates active sharing. Tap it again to stop. If the connection drops, sharing can resume in the same thread while the app stays open. Stop sharing, end voice mode, or lock the phone to prevent reconnection.

You can choose play/pause, track, fast forward, rewind, stop, and record buttons. Volume buttons and gestures your headset handles itself can't be used. Outside voice mode and dictation, the button keeps its usual job.

You can record while the agent is still working. A live call can only start when the thread is idle.

## Start the Android assistant from another app

Choose **Settings → Voice → Assistant project**. Select **Assistant model** to override the project default for new conversations. Live uses the provider’s voice session and may use a separate voice model.

**Allow external microphone activation** is off by default. Turning it on lets **any app on this phone** start recording or Live through T3. Grant microphone, notification and floating window access first. Unlock the phone when prompted. Wait for the start sound before speaking. Use the recording button to send a voice message.

Send an explicit Android intent from a visible activity. Android [restricts background activity launches](https://developer.android.com/guide/components/activities/secure-bal), so a background wake-word service may need a user action.

```kotlin
startActivity(Intent(Intent.ACTION_ASSIST).apply {
    setClassName("com.ttv20.t3code.rtl", "expo.modules.t3voiceoverlay.VoiceAssistantActivity")
    putExtra("mode", "record")
    putExtra("new_thread", true)
})
```

The string `mode` accepts `record`, `live`, or `default` for the preference in Voice settings. A missing or unknown mode opens the assistant without starting the microphone. Under **Repeat activation**, the default continues a conversation you wrote in during the last 30 minutes in the assistant project, even when the caller requests a new one. You can always start a new conversation, or choose **Follow the calling app** to honor `new_thread` (false by default). You can also start a new conversation from the floating controls.

**Finish after silence** sends a recording after 2 seconds of silence. Choose 1.5 or 3 seconds, or turn it off to finish manually. With silence detection on, the assistant discards a recording if it detects no speech for 6 seconds. Other voices and music can keep it recording. Press the recording button to send sooner. Button recordings use silence detection only if you enable it separately.

To share a recorded sentence, choose **T3 Assistant** as the target. Send `ACTION_SEND` with type `audio/wav`, a readable `content://` URI in `EXTRA_STREAM`, and `mode` set to `sentence`. Use a standard 44-byte WAV header and mono 16-bit PCM at 16 kHz, up to 75 seconds. T3 copies the recording before the sender closes. Without the sentence mode or external activation permission, the normal sharing screen opens.

By default, unlock your phone before the assistant sends a sentence. **Allow the assistant while locked** starts a fresh conversation with limited controls on the lock screen. Anyone nearby can instruct the agent and hear its replies. The agent retains its usual permissions.

## Use a car’s voice command button on Android

If your car sends a voice command when you hold the assistant button, choose **T3 Code** and **Always** in Android’s app chooser. This choice can be separate from your default assistant. If another app opens automatically, clear its default under Android’s app settings and try again while parked.

With an unlocked phone and a conversation ready in read-aloud mode, hold the button to record and use it again to send. If no voice conversation can record, T3 Code opens the assistant panel. A recording started this way stops when the screen turns off. The button does not change your microphone preference.

## Skip through a reply on Android

Use **Previous** and **Next** to move one spoken segment at a time. After a reply ends, **Previous** replays the last saved segment. While paused, select a segment and press **Play** to hear it. New updates follow the saved segments. Turning off read aloud clears the history.

While only music is playing, use T3 Code’s controls to revisit a reply. Track buttons are intended for the music player then. A button you assigned to recording keeps that job whenever Android sends it to T3 Code.

On Android 17 and later, your music player can keep the lock screen controls while T3 reads aloud. Without full recording button access, track buttons may change songs during speech. Use the segment controls in T3 instead.

Under **Settings → Voice → Music during read aloud**, choose **Lower volume** (the default) or **Pause music**. This setting applies to speech. For voice messages and dictation, T3 Code always asks music to pause before the microphone opens. It releases the request when recording ends. Your music player decides whether to resume. If you start music yourself, recording continues without trying to pause it again. During dictation the assigned button stops recording and keeps the text in your draft.

## Share media and messages on Android

In **Settings → Voice → Media and messages**, allow Android notification access and enable T3 notifications. Android grants access to all notifications. T3 starts with no message apps selected. Choose apps by package name. Group chats and plain text notifications need a separate opt-in because plain text may not identify the conversation type or sender reliably.

In the desired thread’s voice controls, tap the phone and choose **Media and messages**. You can also grant app access in the same thread. Tap the phone again to stop either permission. **Stop sharing** ends both, including any waiting playback request. Changing the message app list or group setting ends media and message sharing. Locking the phone or turning off the screen ends screen sharing only.

Ask what is playing, change music volume or request playback. Search depends on the active player. Ask what is playing to check the player name. While speech is playing, the latest playback request waits up to 15 seconds. Recording, a call or stopping media access cancels it. Media and local alerts can continue when locked. Ask to be notified for an exact sender, conversation or app package. While unlocked, the alert names the person or conversation you specified, or the app for an app rule. While locked you hear only “New message”. Messages matching the same rule within five seconds share one alert. Alerts use the phone’s offline system voice and last for the sharing session. Cancel by voice or tap the rule in Voice settings.

Unlock to ask about current notifications or reply. Requested messages go to the server and model and can remain in chat history. Only notifications offering quick reply can receive a response. Check the recipient and wording before confirming. Turning off the screen, locking, disconnecting or restarting the server clears pending replies. Read the notification again and confirm a fresh draft. After any send attempt, read notifications again before preparing another reply. If delivery is uncertain, check the messaging app before taking further action.

## Hear what the agent is doing

On Android, turn on **Settings → Voice → Read aloud → Read tool descriptions** to hear the agent's short description of its current step while a thread is reading aloud. Commands themselves are never read, and some descriptions are skipped so speech doesn't fall behind. Agents that don't describe their tools stay silent.

## Improve recognition and cleanup

- **Language & translation**: Pick a language or **Auto** (plus **Translate to English** where supported).
- **Personal & project dictionaries**: Add custom terms and common misspelling aliases in **Settings → Voice** (device-level) or scoped to a project/environment under **Advanced → Dictionary** (up to 100 combined entries; project entries take priority).
- **Silence filtering & filler removal**: Skip silence (on by default) and strip hesitation words.
- **Transcript cleanup** (off by default): Sends the finished transcript and surrounding draft text (never audio) to your [text generation model](./text-generation.md) (or a dedicated **Cleanup model**) to fix punctuation, numbers, and spoken self-corrections (optionally using a custom **Correction cue** like "scratch that"). Press **Skip** during cleanup to insert raw text.

## Microphones and testing

- **Microphone priority**: Rank built-in, wired, Bluetooth, and CarPlay (iOS) devices—T3 Code uses the first connected device in the list. On web and desktop the list is in **Settings → Voice → Advanced → Microphone**; on mobile it is in **Settings → Voice**.
- **Test**: Use **Test microphone** (local 10-second loopback, no transcription) to verify input, and **Test model** to preview raw transcription without cleanup.
- Browser recording requires **HTTPS** or `localhost`—for plain-HTTP remote servers, use the desktop app.
