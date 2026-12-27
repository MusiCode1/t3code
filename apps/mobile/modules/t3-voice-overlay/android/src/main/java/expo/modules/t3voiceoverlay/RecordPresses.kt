package expo.modules.t3voiceoverlay

class RecordPresses {
  companion object {
    // Android routes an unanswered media key to the player after one second.
    fun fresh(now: Long, event: Long) = now - event in 0L..650L

    fun route(ready: Boolean, listener: Boolean, accessibility: Boolean) = when {
      !ready -> "basic"
      listener -> "full"
      accessibility -> "screen"
      else -> "basic"
    }
  }

  enum class Decision { PASS, CONSUME, FIRE }

  private data class Hold(val time: Long, val accessibility: Boolean)
  private val held = mutableMapOf<Pair<Int, Int>, Hold>()
  private var last: Triple<Int, Int, Long>? = null
  @get:Synchronized val pending get() = held.values.any { it.accessibility }

  @get:Synchronized val listenerPending get() = held.values.any { !it.accessibility }

  @Synchronized fun clearListener() {
    held.entries.removeAll { !it.value.accessibility }
  }

  @Synchronized fun decide(device: Int, code: Int, time: Long, down: Boolean, repeats: Int, assigned: Boolean, accessibility: Boolean = true, fire: Boolean = true): Decision {
    val key = device to code
    if (held[key]?.time == time) {
      if (!down) held.remove(key)
      return Decision.CONSUME
    }
    if (!assigned) return Decision.PASS
    if (!down || repeats != 0) return if (accessibility) Decision.PASS else Decision.CONSUME
    val press = Triple(device, code, time)
    if (last == press) return Decision.CONSUME
    last = press
    held[key] = Hold(time, accessibility)
    return if (fire) Decision.FIRE else Decision.CONSUME
  }
}
