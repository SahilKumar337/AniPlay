package com.aniplay.aniplay

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class AniPlayNativePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(AniPlayNativeModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    listOf(
      AniPlayShimmerViewManager(),
      AniPlayBlurSourceViewManager(),
      AniPlayScopedBlurViewManager(),
      AniPlayTabSceneViewManager(),
      AniPlayHeroPagerViewManager(),
    )
}
