package expo.modules.audio

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class ReadAloudSpoolTest {
  @Test
  fun readsInitialAudioBeforeUpstreamFinishesAndAllowsReplay() {
    val file = File.createTempFile("t3-read-aloud-test-", ".mp3")
    val reader = Executors.newSingleThreadExecutor()
    try {
      ReadAloudSpool(file).use { spool ->
        val prefix = ByteArray(48 * 1024) { (it % 256).toByte() }
        val tail = byteArrayOf(1, 2, 3)
        val requested = CountDownLatch(1)
        val heard = reader.submit<ByteArray> {
          spool.open().use { input ->
            requested.countDown()
            val available = spool.available(0, prefix.size + tail.size)
            ByteArray(available).also(input::readFully)
          }
        }
        assertTrue(requested.await(5, TimeUnit.SECONDS))
        spool.append(prefix)
        assertArrayEquals(prefix, heard.get(5, TimeUnit.SECONDS))
        assertNull(spool.lengthAtEnd())
        spool.append(tail)
        spool.finish()
        assertEquals(0, spool.available((prefix.size + tail.size).toLong(), 1))
        spool.open().use { input ->
          val full = ByteArray(prefix.size + tail.size)
          input.readFully(full)
          assertArrayEquals(prefix + tail, full)
        }
      }
      assertFalse(file.exists())
    } finally {
      reader.shutdownNow()
    }
  }

  @Test
  fun closeWakesABlockedReaderAndDeletesPartialAudio() {
    val file = File.createTempFile("t3-read-aloud-test-", ".mp3")
    val reader = Executors.newSingleThreadExecutor()
    try {
      ReadAloudSpool(file).use { spool ->
        val requested = CountDownLatch(1)
        val result = reader.submit<Boolean> {
          requested.countDown()
          try {
            spool.available(0, 4)
            false
          } catch (_: IOException) {
            true
          }
        }
        assertTrue(requested.await(5, TimeUnit.SECONDS))
        spool.close()
        assertTrue(result.get(5, TimeUnit.SECONDS))
      }
      assertFalse(file.exists())
    } finally {
      reader.shutdownNow()
    }
  }
}
