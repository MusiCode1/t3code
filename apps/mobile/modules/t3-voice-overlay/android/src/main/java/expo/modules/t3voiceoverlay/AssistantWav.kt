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

  fun valid(file: File, limited: Boolean = true): Boolean {
    val size = file.length()
    if (size < 46L || size % 2 != 0L || (limited && size > LIMIT + 44L)) return false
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
    } catch (_: IllegalArgumentException) {
      file.delete()
      return null
    } catch (_: Exception) {
      return null
    }
    return runCatching { stage(file) }.getOrNull()
  }

  fun repair(file: File) {
    RandomAccessFile(file, "rw").use { repair(it) }
  }

  private fun repair(output: RandomAccessFile) {
    val length = output.length() and -2L
    require(length in 46L..Int.MAX_VALUE.toLong())
    if (output.length() != length) output.setLength(length)
    output.seek(0)
    output.write(header(length.toInt() - 44))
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
        try {
          while (!stopped()) {
            val n = read(block)
            check(n > 0)
            bytes.clear()
            bytes.asShortBuffer().put(block, 0, n)
            output.write(bytes.array(), 0, n * 2)
            process(block, n)
          }
        } finally {
          repair(output)
        }
      }
      return stage(file)
    } catch (_: Exception) {
      return null
    }
  }
}
