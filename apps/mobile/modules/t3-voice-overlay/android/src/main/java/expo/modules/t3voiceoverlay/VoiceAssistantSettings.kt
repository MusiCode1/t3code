package expo.modules.t3voiceoverlay

import android.app.Activity
import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings

internal object VoiceAssistantSettings {
  private fun roleManager(context: Context): RoleManager? =
    if (Build.VERSION.SDK_INT >= 29) context.getSystemService(RoleManager::class.java) else null

  private fun picker() = Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)

  fun status(context: Context): String {
    val roles = roleManager(context)
    if (Build.VERSION.SDK_INT >= 29 && roles != null) {
      if (!roles.isRoleAvailable(RoleManager.ROLE_ASSISTANT)) return "unavailable"
      return if (roles.isRoleHeld(RoleManager.ROLE_ASSISTANT)) "active" else "inactive"
    }
    val current = Settings.Secure.getString(context.contentResolver, "assistant")
    if (current?.substringBefore('/') == context.packageName) return "active"
    return if (picker().resolveActivity(context.packageManager) != null) "inactive" else "unavailable"
  }

  fun choose(activity: Activity): Boolean = try {
    // The assistant role can be available while the role request UI refuses requests.
    activity.startActivity(picker())
    true
  } catch (_: RuntimeException) {
    false
  }

  fun storage(context: Context) = context.getSharedPreferences("t3-voice-assistant", Context.MODE_PRIVATE)
}
