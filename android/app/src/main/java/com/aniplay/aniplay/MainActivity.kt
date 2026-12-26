package com.aniplay.aniplay

import android.app.PictureInPictureParams
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Rational
import android.view.Display
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.core.view.WindowCompat
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentManager
import expo.modules.splashscreen.SplashScreenManager
import expo.modules.video.managers.VideoManager

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

import expo.modules.ReactActivityDelegateWrapper

class MainActivity : ReactActivity() {
  @Suppress("DEPRECATION")
  override fun onCreate(savedInstanceState: Bundle?) {
    // Set the theme to AppTheme BEFORE onCreate to support
    // coloring the background, status bar, and navigation bar.
    // This is required for expo-splash-screen.
    // setTheme(R.style.AppTheme)
    SplashScreenManager.registerOnActivity(this)
    super.onCreate(null)
    try {
      // Allow edge-to-edge rendering behind the 3-button / gesture nav bar with zero system scrim.
      WindowCompat.setDecorFitsSystemWindows(window, false)
      window.statusBarColor = Color.TRANSPARENT
      window.navigationBarColor = Color.TRANSPARENT
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        window.isStatusBarContrastEnforced = false
        window.isNavigationBarContrastEnforced = false
      }
      window.addFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED)
    } catch (_: Throwable) {}
    applyPreferredHighRefreshRate()
    registerTransitionHardwareLayerHelper()
    installSignatureLaunchOverlay()
    AniPlayAdminMonitor.captureLaunchIntent(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    AniPlayAdminMonitor.captureLaunchIntent(intent)
  }

  companion object {
    @JvmField
    @Volatile
    var isTransitionActive: Boolean = false

    @JvmField
    @Volatile
    var isSignatureIntroActive: Boolean = false

    @Volatile
    var signatureRevealListener: (() -> Unit)? = null
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private var signatureLaunchView: AniPlaySignatureLaunchView? = null
  private var signatureBeginScheduled: Boolean = false
  private val signatureFallbackTask = Runnable {
    markSignatureAppReady()
  }

  private fun installSignatureLaunchOverlay() {
    try {
      val contentRoot = findViewById<ViewGroup>(android.R.id.content) ?: return
      val view = AniPlaySignatureLaunchView(
        context = this,
        onPortalRevealStart = {
          isSignatureIntroActive = false
          try { signatureRevealListener?.invoke() } catch (_: Throwable) {}
        },
        onFinished = {
          isSignatureIntroActive = false
          signatureLaunchView = null
        },
      )
      isSignatureIntroActive = true
      signatureLaunchView = view
      contentRoot.addView(
        view,
        FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.MATCH_PARENT,
        ),
      )
      // Safety trigger if JS takes slightly longer to finish initial layout on low-end devices
      mainHandler.postDelayed(signatureFallbackTask, 950L)
    } catch (_: Throwable) {
      isSignatureIntroActive = false
    }
  }

  fun beginSignatureLaunch() {
    val hideOsSplash = Runnable {
      try {
        SplashScreenManager.hide()
      } catch (_: Throwable) {}
    }
    if (Looper.myLooper() == Looper.getMainLooper()) {
      hideOsSplash.run()
    } else {
      mainHandler.post(hideOsSplash)
    }
  }

  fun markSignatureAppReady() {
    mainHandler.removeCallbacks(signatureFallbackTask)
    val startRun = Runnable {
      if (signatureBeginScheduled) return@Runnable
      signatureBeginScheduled = true
      try {
        SplashScreenManager.hide()
      } catch (_: Throwable) {}
      val view = signatureLaunchView
      if (view != null) {
        view.postOnAnimation {
          try {
            view.startContinuousReveal()
          } catch (_: Throwable) {}
        }
      }
    }
    if (Looper.myLooper() == Looper.getMainLooper()) {
      startRun.run()
    } else {
      mainHandler.post(startRun)
    }
  }
  private val activeNativeTransitionTokens = HashSet<Int>()
  private var jsTransitionHintActive: Boolean = false

  private val transitionIdleResetTask = Runnable {
    activeNativeTransitionTokens.clear()
    jsTransitionHintActive = false
    if (isTransitionActive) {
      isTransitionActive = false
      AniPlayScopedBlurView.notifyTransitionSettled()
    }
  }

  private fun syncTransitionState(timeoutMs: Long) {
    val active = activeNativeTransitionTokens.isNotEmpty() || jsTransitionHintActive
    isTransitionActive = active
    mainHandler.removeCallbacks(transitionIdleResetTask)
    if (active) {
      mainHandler.postDelayed(transitionIdleResetTask, timeoutMs.coerceIn(120L, 650L))
    } else {
      AniPlayScopedBlurView.notifyTransitionSettled()
    }
  }

  /**
   * Called synchronously on the Android UI thread by patched react-native-screens
   * ScreensCoordinatorLayout when any stack fragment animation starts, ends, or aborts.
   * Ensures hardware-layer + blur freeze behave identically across hardware back,
   * header back, swipe-back gestures, PlayerScreen, and push opens.
   */
  fun setNativeTransitionActive(token: Int, active: Boolean, durationMs: Long) {
    val update = Runnable {
      try {
        if (active) {
          activeNativeTransitionTokens.add(token)
          jsTransitionHintActive = false
          val safeTimeout = if (durationMs > 0L) durationMs + 80L else 520L
          syncTransitionState(safeTimeout)
        } else {
          activeNativeTransitionTokens.remove(token)
          if (activeNativeTransitionTokens.isEmpty()) {
            jsTransitionHintActive = false
          }
          syncTransitionState(520L)
        }
      } catch (_: Throwable) {}
    }
    if (Looper.myLooper() == Looper.getMainLooper()) {
      update.run()
    } else {
      mainHandler.post(update)
    }
  }

  fun prepareTransitionLayers(isClosing: Boolean) {
    isTransitionActive = true
    runOnUiThread {
      try {
        jsTransitionHintActive = true
        val timeoutMs = if (isClosing) 480L else 480L
        syncTransitionState(timeoutMs)
      } catch (_: Throwable) {}
    }
  }

  fun clearTransitionLayers() {
    runOnUiThread {
      try {
        jsTransitionHintActive = false
        // Keep active if a native fragment animation token is still visibly animating
        syncTransitionState(520L)
      } catch (_: Throwable) {}
    }
  }

  private fun registerTransitionHardwareLayerHelper() {
    try {
      supportFragmentManager.registerFragmentLifecycleCallbacks(
        object : FragmentManager.FragmentLifecycleCallbacks() {
          override fun onFragmentViewCreated(
            fm: FragmentManager,
            f: Fragment,
            v: View,
            savedInstanceState: Bundle?,
          ) {
            if (f.javaClass.name != "com.swmansion.rnscreens.ScreenStackFragment") return
            try {
              val first = fm.fragments.firstOrNull {
                it.javaClass.name == "com.swmansion.rnscreens.ScreenStackFragment"
              }
              if (f === first) return
              jsTransitionHintActive = true
              syncTransitionState(480L)
            } catch (_: Throwable) {}
          }
        },
        true,
      )
    } catch (_: Throwable) {}
  }

  @Volatile
  private var wasInPipMode: Boolean = false

  private fun buildSmoothManualPipParams(): PictureInPictureParams {
    val builder = PictureInPictureParams.Builder()
      .setAspectRatio(Rational(16, 9))
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      try {
        builder.setSeamlessResizeEnabled(true)
      } catch (_: NoSuchMethodError) {
      } catch (_: Throwable) {}
    }
    return builder.build()
  }

  override fun enterPictureInPictureMode(params: PictureInPictureParams): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      return super.enterPictureInPictureMode(buildSmoothManualPipParams())
    }
    return super.enterPictureInPictureMode(params)
  }

  override fun onStart() {
    super.onStart()
    try {
      startService(Intent(this, AniPlayTaskCleanupService::class.java))
    } catch (_: Throwable) {}
  }

  override fun onPictureInPictureModeChanged(
    isInPictureInPictureMode: Boolean,
    newConfig: Configuration,
  ) {
    super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
    if (isInPictureInPictureMode) {
      wasInPipMode = true
      try { window.decorView.setBackgroundColor(Color.BLACK) } catch (_: Throwable) {}
    } else if (wasInPipMode) {
      mainHandler.postDelayed({
        val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && this@MainActivity.isInPictureInPictureMode
        if (!inPip && !lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)) {
          wasInPipMode = false
          try {
            VideoManager.pauseAndStopAllPlayers(stopPlayback = isFinishing)
          } catch (_: Throwable) {}
        }
      }, 120L)
    }
  }

  override fun onStop() {
    super.onStop()
    val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode
    if (!inPip && !isChangingConfigurations) {
      wasInPipMode = false
      try {
        VideoManager.pauseAndStopAllPlayers(stopPlayback = isFinishing)
      } catch (_: Throwable) {}
    }
  }

  override fun onDestroy() {
    activeNativeTransitionTokens.clear()
    jsTransitionHintActive = false
    isTransitionActive = false
    isSignatureIntroActive = false
    signatureRevealListener = null
    signatureLaunchView = null
    mainHandler.removeCallbacks(signatureFallbackTask)
    mainHandler.removeCallbacks(transitionIdleResetTask)
    try {
      VideoManager.pauseAndStopAllPlayers(stopPlayback = true)
    } catch (_: Throwable) {}
    super.onDestroy()
  }

  override fun onResume() {
    super.onResume()
    applyPreferredHighRefreshRate()
  }

  private fun applyPreferredHighRefreshRate() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
    try {
      val activeDisplay: Display? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        display
      } else {
        @Suppress("DEPRECATION")
        windowManager.defaultDisplay
      }
      val displayObj = activeDisplay ?: return
      val currentMode = displayObj.mode
      val bestMode = displayObj.supportedModes
        .asSequence()
        .filter { it.physicalWidth == currentMode.physicalWidth && it.physicalHeight == currentMode.physicalHeight }
        .maxByOrNull { it.refreshRate }
        ?: return

      val lp = window.attributes
      if (lp.preferredDisplayModeId != bestMode.modeId) {
        lp.preferredDisplayModeId = bestMode.modeId
        window.attributes = lp
      }
    } catch (_: Throwable) {}
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "main"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate {
    return ReactActivityDelegateWrapper(
          this,
          BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,
          object : DefaultReactActivityDelegate(
              this,
              mainComponentName,
              fabricEnabled
          ){})
  }

  /**
    * Align the back button behavior with Android S
    * where moving root activities to background instead of finishing activities.
    * @see <a href="https://developer.android.com/reference/android/app/Activity#onBackPressed()">onBackPressed</a>
    */
  override fun invokeDefaultOnBackPressed() {
      if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.R) {
          if (!moveTaskToBack(false)) {
              // For non-root activities, use the default implementation to finish them.
              super.invokeDefaultOnBackPressed()
          }
          return
      }

      // Use the default back button implementation on Android S
      // because it's doing more than [Activity.moveTaskToBack] in fact.
      super.invokeDefaultOnBackPressed()
  }
}
