package expo.modules.t3voiceoverlay

import java.io.File
import java.io.InputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

internal object AssistantWav {
  const val RATE = 16000
  const val BLOCK = 4800
  private const val LIMIT = 75 * RATE * 2

  private fun header(bytes: Int) = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN).apply {
    put("RIFF".toByteArray()).putInt(bytes + 36).put("WAVEfmt ".toByteArray())
    putInt(16).putShort(1).putShort(1).putInt(RATE).putInt(RATE * 2)
    putShort(2).putShort(16).put("data".toByteArray()).putInt(bytes)
  }.array()

  fun valid(file: File): Boolean {
    if (file.length() !in 46L..(LIMIT + 44L) || file.length() % 2 != 0L) return false
    val actual = ByteArray(44)
    RandomAccessFile(file, "r").use { it.readFully(actual) }
    return header(file.length().toInt() - 44).contentEquals(actual)
  }

  fun copy(file: File, open: () -> InputStream, stage: (File) -> File): File? {
    try {
      val input = open()
      input.use { stream ->
        file.outputStream().use { output ->
          val buffer = ByteArray(16384)
          var size = 0
          while (true) {
            val count = stream.read(buffer)
            if (count < 0) break
            size += count
            require(count > 0 && size <= LIMIT + 44)
            output.write(buffer, 0, count)
          }
          require(size > 44 && size % 2 == 0)
        }
      }
      require(valid(file))
      return stage(file)
    } catch (_: Exception) {
      file.delete()
      return null
    }
  }

  fun capture(
    file: File,
    stopped: () -> Boolean,
    read: (ShortArray) -> Int,
    process: (ShortArray, Int) -> Unit,
    stage: (File) -> File,
  ): File? {
    try {
      RandomAccessFile(file, "rw").use { output ->
        output.write(header(0))
        val bytes = ByteBuffer.allocate(BLOCK * 2).order(ByteOrder.LITTLE_ENDIAN)
        val block = ShortArray(BLOCK)
        while (!stopped()) {
          val n = read(block)
          check(n > 0)
          bytes.clear()
          bytes.asShortBuffer().put(block, 0, n)
          output.write(bytes.array(), 0, n * 2)
          process(block, n)
        }
        require(output.length() > 44)
        output.seek(0)
        output.write(header(output.length().toInt() - 44))
      }
      return stage(file)
    } catch (_: Exception) {
      file.delete()
      return null
    }
  }
}
