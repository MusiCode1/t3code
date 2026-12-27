package expo.modules.t3voiceoverlay

class RecordPresses {
  companion object {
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

  @Synchronized fun decide(device: Int, code: Int, time: Long, down: Boolean, repeats: Int, assigned: Boolean, accessibility: Boolean = true): Decision {
    val key = device to code
    if (held[key]?.time == time) {
      if (!down) held.remove(key)
      return Decision.CONSUME
    }
    if (!down || repeats != 0 || !assigned) return Decision.PASS
    val press = Triple(device, code, time)
    if (last == press) return Decision.CONSUME
    last = press
    held[key] = Hold(time, accessibility)
    return Decision.FIRE
  }
}
