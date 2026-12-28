package watch.mote.app

import android.content.Intent
import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

/** Android 10 as it left the factory: its WebView cannot keep the token to the page, so there is no page. */
@RunWith(AndroidJUnit4::class)
class OldDeviceTest : Screen() {
  @Test fun anOldWebViewIsRefusedInWords() {
    screen = device.startActivitySync(Intent(device.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
    val expected = listOf(screen.getString(R.string.old_webview), screen.getString(R.string.try_again))
    until("no word about the WebView") { words() == expected }
    assertNull(screen.web)
    if (Build.VERSION.SDK_INT < 30) assertEquals("inside", screen.filesDir.resolve("place").readText())
    device.runOnMainSync { screen.finish() }
  }
}
