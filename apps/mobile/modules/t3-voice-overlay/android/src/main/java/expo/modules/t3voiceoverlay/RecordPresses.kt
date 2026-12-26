package expo.modules.t3voiceoverlay

internal class RecordPresses {
  enum class Decision { PASS, CONSUME, FIRE }

  private val held = mutableMapOf<Pair<Int, Int>, Long>()
  val pending get() = held.isNotEmpty()

  fun decide(device: Int, code: Int, time: Long, down: Boolean, repeats: Int, assigned: Boolean): Decision {
    val key = device to code
    if (held[key] == time) {
      if (!down) held.remove(key)
      return Decision.CONSUME
    }
    if (!down || repeats != 0 || !assigned) return Decision.PASS
    held[key] = time
    return Decision.FIRE
  }
}
