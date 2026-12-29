      Function("setReadAloudDucking") { playlist: AudioPlaylist, duck: Boolean ->
        runOnMain { playlist.duckMusic = duck }
      }

      Function("setReadAloudNavigation") { playlist: AudioPlaylist, previous: Boolean, next: Boolean, active: Boolean ->
        runOnMain { playlist.updateNavigation(previous, next, active) }
      }

      Function("armReadAloud") { playlist: AudioPlaylist, requested: Boolean, revision: Int ->
        runOnMain {
          playlist.readAloudRevision = revision
          playlist.ref.setAudioAttributes(androidx.media3.common.AudioAttributes.Builder()
            .setUsage(androidx.media3.common.C.USAGE_MEDIA)
            .setContentType(androidx.media3.common.C.AUDIO_CONTENT_TYPE_SPEECH).build(), false)
          playlist.armSpeech(requested)
        }
      }

      Function("selectReadAloud") { playlist: AudioPlaylist, index: Int, selection: Int ->
        runOnMain {
          playlist.selection = selection
          playlist.skipTo(index)
        }
      }

      Function("setReadAloudPlayback") { playlist: AudioPlaylist, requested: Boolean, revision: Int ->
        runOnMain {
          playlist.readAloudRevision = revision
          playlist.readAloudRequested = requested
          playlist.isPaused = false
          if (requested) playlist.selectSpeech() else playlist.updateSpeech()
        }
      }

      Function("continueReadAloudPlayback") { playlist: AudioPlaylist ->
        runOnMain {
          if (playlist.readAloudRevision != null) {
            playlist.selectSpeech()
          }
        }
      }

      AsyncFunction("removeReadAloudSource") { playlist: AudioPlaylist, index: Int ->
        runOnMain { playlist.remove(index) }
      }

      AsyncFunction("detachReadAloud") { playlist: AudioPlaylist ->
        runOnMain {
          playlist.detachReadAloud()
          playlists.remove(playlist.id)
          releaseAudioFocusIfUnused()
        }
      }
