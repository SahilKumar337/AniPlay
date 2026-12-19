# Project-specific ProGuard / R8 keep rules for AniPlay Native release builds
-keep class com.aniplay.aniplay.** { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
    @com.facebook.react.bridge.ReactMethod <methods>;
    native <methods>;
}

# React Native core & New Architecture (Fabric / TurboModules / JNI)
-keep class com.facebook.react.** { *; }
-keep class com.facebook.jni.** { *; }
-keep class com.facebook.hermes.** { *; }

# Software Mansion stack (Reanimated, Worklets, Gesture Handler, Screens)
-keep class com.swmansion.reanimated.** { *; }
-keep class com.swmansion.worklets.** { *; }
-keep class com.swmansion.gesturehandler.** { *; }
-keep class com.swmansion.rnscreens.** { *; }

# Expo Modules Core + expo-video / expo-image / navigation-bar / system-ui
-keep class expo.modules.** { *; }
-keep class * extends expo.modules.kotlin.modules.Module { *; }
-keep class com.bumptech.glide.** { *; }

# ExoPlayer / Media3 (HLS / extractors / renderers / reflection)
-keep class androidx.media3.** { *; }

# UI & storage native modules
-keep class com.horcrux.svg.** { *; }
-keep class com.th3rdwave.safeareacontext.** { *; }
-keep class com.shopify.reactnative.flash_list.** { *; }
-keep class com.reactnativecommunity.asyncstorage.** { *; }

# OkHttp / Cronet / Annotations benign R8 suppressions
-keep class org.chromium.net.** { *; }
-dontwarn org.chromium.**
-dontwarn com.google.errorprone.**
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn javax.annotation.**
-dontwarn java.lang.invoke.StringConcatFactory
-dontwarn org.codehaus.**
