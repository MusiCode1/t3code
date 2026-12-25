package expo.modules.t3voiceoverlay

import android.graphics.Color
import kotlin.math.roundToInt

internal data class VoiceToneColors(val solid: Int, val bg: Int)

internal data class VoiceOverlayPalette(
  val surface: Int,
  val text: Int,
  val muted: Int,
  val soft: Int,
  val ink: Int,
  val onInk: Int,
  val stop: Int,
  val track: Int,
  val pale: Int,
  val onPale: Int,
  val callGo: Int,
  val onSolid: Int,
  val idle: VoiceToneColors,
  val rec: VoiceToneColors,
  val work: VoiceToneColors,
  val speak: VoiceToneColors,
  val need: VoiceToneColors,
  val listen: VoiceToneColors,
) {
  val active: Int get() = listen.solid
  val activeBg: Int get() = listen.bg
  val read: Int get() = speak.solid
  val readBg: Int get() = speak.bg

  fun tone(name: String): VoiceToneColors = when (name) {
    "rec" -> rec
    "work" -> work
    "speak" -> speak
    "need" -> need
    "listen" -> listen
    else -> idle
  }

  fun isTinted(name: String): Boolean = name == "rec" || name == "need" || name == "listen"

  fun panelBackground(toneName: String): Int {
    if (!isTinted(toneName)) return surface
    return mixColors(tone(toneName).bg, surface, 0.66f)
  }

  fun buttonSoft(toneName: String): Int {
    if (!isTinted(toneName)) return soft
    return mixColors(surface, panelBackground(toneName), 0.84f)
  }

  fun trackColor(toneName: String): Int {
    if (!isTinted(toneName)) return track
    return mixColors(tone(toneName).solid, panelBackground(toneName), 0.26f)
  }

  fun disabledIcon(toneName: String): Int = withAlpha(text, 0.26f)

  fun borderStroke(): Int = withAlpha(text, 0.09f)

  fun haloColor(): Int = withAlpha(stop, 0.26f)
}

internal fun mixColors(fg: Int, bg: Int, ratio: Float): Int {
  val inv = 1f - ratio
  val r = (Color.red(fg) * ratio + Color.red(bg) * inv).roundToInt().coerceIn(0, 255)
  val g = (Color.green(fg) * ratio + Color.green(bg) * inv).roundToInt().coerceIn(0, 255)
  val b = (Color.blue(fg) * ratio + Color.blue(bg) * inv).roundToInt().coerceIn(0, 255)
  return Color.rgb(r, g, b)
}

internal fun withAlpha(color: Int, alpha: Float): Int =
  Color.argb((alpha * 255f).roundToInt().coerceIn(0, 255), Color.red(color), Color.green(color), Color.blue(color))

internal fun voiceOverlayPalette(dark: Boolean): VoiceOverlayPalette = if (dark) {
  VoiceOverlayPalette(
    surface = 0xff242434.toInt(),
    text = 0xfff8f6ff.toInt(),
    muted = 0xffc4bed8.toInt(),
    soft = 0xff38384e.toInt(),
    ink = 0xfff8f6ff.toInt(),
    onInk = 0xff1f1b33.toInt(),
    stop = 0xffd93444.toInt(),
    track = 0xff4a4a63.toInt(),
    pale = 0xff4a2b38.toInt(),
    onPale = 0x80ff8d95.toInt(),
    callGo = 0xff0b7857.toInt(),
    onSolid = 0xff1f1b33.toInt(),
    idle = VoiceToneColors(0xffb6b0cd.toInt(), 0xff35354a.toInt()),
    rec = VoiceToneColors(0xffff8d95.toInt(), 0xff642330.toInt()),
    work = VoiceToneColors(0xff9cc3ff.toInt(), 0xff21427a.toInt()),
    speak = VoiceToneColors(0xffcdbcff.toInt(), 0xff4b3d86.toInt()),
    need = VoiceToneColors(0xffffcb70.toInt(), 0xff64480f.toInt()),
    listen = VoiceToneColors(0xff7fe6c2.toInt(), 0xff1d5142.toInt()),
  )
} else {
  VoiceOverlayPalette(
    surface = 0xfffdfbff.toInt(),
    text = 0xff1f1b33.toInt(),
    muted = 0xff575170.toInt(),
    soft = 0xffece9f5.toInt(),
    ink = 0xff1f1b33.toInt(),
    onInk = 0xffffffff.toInt(),
    stop = 0xffcf2233.toInt(),
    track = 0xffdcd8e8.toInt(),
    pale = 0xfff6dfe1.toInt(),
    onPale = 0x70cf2233.toInt(),
    callGo = 0xff0b7857.toInt(),
    onSolid = 0xffffffff.toInt(),
    idle = VoiceToneColors(0xff6a6484.toInt(), 0xffefecf7.toInt()),
    rec = VoiceToneColors(0xffcf2233.toInt(), 0xfffde2e3.toInt()),
    work = VoiceToneColors(0xff2a62cc.toInt(), 0xffdfe9fe.toInt()),
    speak = VoiceToneColors(0xff6243c7.toInt(), 0xffe8e0ff.toInt()),
    need = VoiceToneColors(0xffa65f00.toInt(), 0xffffe8bf.toInt()),
    listen = VoiceToneColors(0xff0b7857.toInt(), 0xffd2f2e3.toInt()),
  )
}
