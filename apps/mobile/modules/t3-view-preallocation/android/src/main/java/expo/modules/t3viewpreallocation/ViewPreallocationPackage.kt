package expo.modules.t3viewpreallocation

import android.app.Application
import android.content.Context
import android.util.Log
import com.facebook.react.internal.featureflags.ReactNativeFeatureFlags
import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsOverrides_RNOSS_Stable_Android
import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsProvider
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/**
 * React Native 0.88 can lose a preallocated view that is flattened right after it mounts, then stop
 * every surface and leave a blank app (react/react-native#60018). Remove this module with 0.89.
 */
class ViewPreallocationPackage : Package {
  override fun createApplicationLifecycleListeners(
    context: Context
  ): List<ApplicationLifecycleListener> = listOf(DisableViewPreallocation)
}

private object DisableViewPreallocation : ApplicationLifecycleListener {
  /** Runs after loadReactNative() set the stable flags and before the first React host exists. */
  override fun onCreate(application: Application) {
    val flags =
      object :
        ReactNativeFeatureFlagsProvider by ReactNativeFeatureFlagsOverrides_RNOSS_Stable_Android() {
        override fun disableViewPreallocationAndroid() = true
      }
    val read = ReactNativeFeatureFlags.dangerouslyForceOverride(flags)
    Log.i(
      "T3ViewPreallocation",
      "disabled=${ReactNativeFeatureFlags.disableViewPreallocationAndroid()} readBefore=$read"
    )
  }
}
