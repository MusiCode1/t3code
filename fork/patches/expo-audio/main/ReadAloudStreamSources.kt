package expo.modules.audio

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

@UnstableApi
internal class ReadAloudStreamSources(private val cache: File) {
  private val files = ConcurrentHashMap<String, ReadAloudSpool>()

  fun open(): String {
    val uri = "t3-read-aloud://audio/${UUID.randomUUID()}.mp3"
    val file = File.createTempFile("t3-read-aloud-", ".mp3", cache)
    try {
      files[uri] = ReadAloudSpool(file)
    } catch (error: IOException) {
      file.delete()
      throw error
    }
    return uri
  }

  fun exists(uri: String) = files[uri]?.exists() == true

  fun append(uri: String, bytes: ByteArray) =
    requireNotNull(files[uri]).append(bytes)

  fun finish(uri: String) {
    files[uri]?.finish()
  }

  fun remove(uri: String) {
    files.remove(uri)?.close()
  }

  fun clear() {
    for (uri in files.keys) remove(uri)
  }

  fun factory(fallback: DataSource.Factory) = DataSource.Factory {
    object : DataSource {
      private val listeners = mutableListOf<TransferListener>()
      private var source: DataSource? = null

      override fun addTransferListener(listener: TransferListener) {
        listeners.add(listener)
        source?.addTransferListener(listener)
      }

      override fun open(dataSpec: DataSpec): Long {
        val next = if (dataSpec.uri.scheme == "t3-read-aloud") {
          val file = files[dataSpec.uri.toString()] ?: throw IOException("Read-aloud stream unavailable")
          StreamDataSource(file)
        } else {
          fallback.createDataSource()
        }
        source = next
        listeners.forEach(next::addTransferListener)
        return next.open(dataSpec)
      }

      override fun getUri(): Uri? = source?.uri
      override fun getResponseHeaders(): Map<String, List<String>> =
        source?.responseHeaders ?: emptyMap()
      override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
        checkNotNull(source).read(buffer, offset, length)

      override fun close() {
        val previous = source
        source = null
        previous?.close()
      }
    }
  }

  private class StreamDataSource(private val spool: ReadAloudSpool) : BaseDataSource(false) {
    private var uri: Uri? = null
    private var reader: RandomAccessFile? = null
    private var started = false
    private var position = 0L
    private var remaining = C.LENGTH_UNSET.toLong()

    override fun open(dataSpec: DataSpec): Long {
      transferInitializing(dataSpec)
      uri = dataSpec.uri
      position = dataSpec.position
      reader = spool.open().also { it.seek(position) }
      remaining = if (dataSpec.length != C.LENGTH_UNSET.toLong()) dataSpec.length
      else spool.lengthAtEnd()?.let { (it - position).coerceAtLeast(0) } ?: C.LENGTH_UNSET.toLong()
      started = true
      transferStarted(dataSpec)
      return remaining
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
      if (length == 0) return 0
      if (remaining == 0L) return C.RESULT_END_OF_INPUT
      val limit = if (remaining < 0) length else minOf(remaining, length.toLong()).toInt()
      val available = spool.available(position, limit)
      if (available == 0) return C.RESULT_END_OF_INPUT
      val read = checkNotNull(reader).read(buffer, offset, available)
      if (read > 0) {
        position += read
        if (remaining >= 0) remaining -= read
        bytesTransferred(read)
      }
      return read
    }

    override fun getUri(): Uri? = uri

    override fun close() {
      uri = null
      try {
        reader?.close()
      } finally {
        reader = null
        if (started) {
          started = false
          transferEnded()
        }
      }
    }
  }
}
