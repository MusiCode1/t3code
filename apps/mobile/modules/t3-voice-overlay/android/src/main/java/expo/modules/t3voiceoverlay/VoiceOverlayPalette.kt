package expo.modules.t3voiceoverlay

internal data class VoiceOverlayPalette(
    val surface: Int, val text: Int, val soft: Int, val muted: Int,
    val active: Int, val activeBg: Int, val read: Int, val readBg: Int
  )

internal fun voiceOverlayPalette(dark: Boolean) = if (dark) {
    VoiceOverlayPalette(0xff242434.toInt(), 0xfff8f6ff.toInt(), 0xff39394d.toInt(), 0xffccc7de.toInt(),
      0xff98e8c8.toInt(), 0xff204b3f.toInt(), 0xffe6dfff.toInt(), 0xff554689.toInt())
  } else {
    VoiceOverlayPalette(0xfffdfbff.toInt(), 0xff211d37.toInt(), 0xffeeeaf6.toInt(), 0xff554f68.toInt(),
      0xff085843.toInt(), 0xffc7eedf.toInt(), 0xff38276d.toInt(), 0xffe2d9ff.toInt())
  }
