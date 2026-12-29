package expo.modules.audio

import java.io.Closeable
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.io.RandomAccessFile
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

internal class ReadAloudSpool(private val file: File) : Closeable {
  private val lock = ReentrantLock()
  private val updated = lock.newCondition()
  private val writer = RandomAccessFile(file, "rw")
  private var size = 0L
  private var finished = false
  private var closed = false

  fun append(bytes: ByteArray) = lock.withLock {
    check(!closed && !finished)
    check(size + bytes.size <= 16L * 1024 * 1024)
    writer.write(bytes)
    size += bytes.size
    updated.signalAll()
  }

  fun finish() = lock.withLock {
    if (!closed && !finished) {
      writer.close()
      finished = true
      updated.signalAll()
    }
  }

  fun exists() = file.exists()

  fun open() = lock.withLock {
    if (closed) throw IOException("Read-aloud stream was removed")
    RandomAccessFile(file, "r")
  }

  fun available(position: Long, length: Int): Int = lock.withLock {
    while (!closed && !finished && position >= size) {
      try {
        updated.await()
      } catch (_: InterruptedException) {
        throw InterruptedIOException("Read-aloud playback interrupted")
      }
    }
    if (closed) throw IOException("Read-aloud stream was removed")
    (size - position).coerceIn(0, length.toLong()).toInt()
  }

  fun lengthAtEnd(): Long? = lock.withLock { if (finished) size else null }

  override fun close() = lock.withLock {
    if (!closed) {
      closed = true
      updated.signalAll()
      try {
        writer.close()
      } finally {
        file.delete()
      }
    }
  }
}
