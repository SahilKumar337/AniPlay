package com.aniplay.aniplay

import android.app.Application
import android.content.ComponentCallbacks2
import android.content.res.Configuration
import android.os.Process

import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.ReactPackage
import com.facebook.react.ReactHost
import com.facebook.react.common.ReleaseLevel
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint
import com.facebook.react.modules.network.OkHttpClientFactory
import com.facebook.react.modules.network.OkHttpClientProvider
import com.facebook.react.modules.network.ReactCookieJarContainer

import expo.modules.ApplicationLifecycleDispatcher
import expo.modules.ExpoReactHostFactory

import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.ThreadFactory
import java.util.concurrent.TimeUnit
import okhttp3.Cache
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import okhttp3.Protocol

class MainApplication : Application(), ReactApplication {

  private val sharedOkHttpClient: OkHttpClient by lazy {
    val okHttpExecutor = Executors.newCachedThreadPool(
      ThreadFactory { r ->
        Thread({
          try {
            Process.setThreadPriority(Process.THREAD_PRIORITY_LESS_FAVORABLE)
          } catch (_: Throwable) {}
          r.run()
        }, "OkHttp Dispatcher")
      },
    )
    val dispatcher = Dispatcher(okHttpExecutor).apply {
      maxRequests = 96
      maxRequestsPerHost = 12
    }
    val cache = Cache(File(applicationContext.cacheDir, "http_cache"), 32L * 1024L * 1024L)
    OkHttpClient.Builder()
      .dns(AniPlayResilientDns)
      .connectionPool(ConnectionPool(20, 5, TimeUnit.MINUTES))
      .dispatcher(dispatcher)
      .cache(cache)
      .cookieJar(ReactCookieJarContainer())
      .protocols(listOf(Protocol.HTTP_2, Protocol.HTTP_1_1))
      .connectTimeout(12, TimeUnit.SECONDS)
      .readTimeout(60, TimeUnit.SECONDS)
      .writeTimeout(20, TimeUnit.SECONDS)
      .retryOnConnectionFailure(true)
      .build()
  }

  override val reactHost: ReactHost by lazy {
    ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          add(AniPlayNativePackage())
        },
      useDevSupport = BuildConfig.DEBUG
    )
  }

  override fun onCreate() {
    super.onCreate()
    OkHttpClientProvider.setOkHttpClientFactory(OkHttpClientFactory { sharedOkHttpClient })
    DefaultNewArchitectureEntryPoint.releaseLevel = try {
      ReleaseLevel.valueOf(BuildConfig.REACT_NATIVE_RELEASE_LEVEL.uppercase())
    } catch (e: IllegalArgumentException) {
      ReleaseLevel.STABLE
    }
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
    Thread({
      try {
        expo.modules.video.ExpoVideoHlsPrefetcher.initCronet(applicationContext)
      } catch (_: Throwable) {}
      try {
        AniPlaySyncOutbox.scheduleIfPending(applicationContext)
      } catch (_: Throwable) {}
    }, "aniplay-phase2-init").apply { isDaemon = true }.start()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    ApplicationLifecycleDispatcher.onConfigurationChanged(this, newConfig)
  }

  override fun onTrimMemory(level: Int) {
    super.onTrimMemory(level)
    try {
      if (level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
        expo.modules.video.ExpoVideoHlsPrefetcher.trimMemory(
          aggressive = level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND
        )
      }
      if (level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
        sharedOkHttpClient.connectionPool.evictAll()
      }
    } catch (_: Throwable) {}
  }
}
