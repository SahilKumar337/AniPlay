const fs = require('fs');
const path = require('path');

const base = path.join(
  __dirname,
  '..',
  'node_modules',
  'react-native-screens',
  'android',
  'src',
  'main',
  'java',
  'com',
  'swmansion',
  'rnscreens'
);

function patchFile(relPath, marker, replacer) {
  const fullPath = path.join(base, relPath);
  if (!fs.existsSync(fullPath)) return;
  const orig = fs.readFileSync(fullPath, 'utf8');
  if (orig.includes(marker)) return;
  const next = replacer(orig);
  if (!next || next === orig) {
    throw new Error(`[patch-rnscreens] Patch pattern did not match in ${relPath}`);
  }
  fs.writeFileSync(fullPath, next, 'utf8');
  console.log(`[patch-rnscreens] Patched ${relPath}`);
}

// 1. Guard Screen hardware layer promotion against SurfaceView holes & reset on detach
patchFile('Screen.kt', 'ANIPLAY_RNSCREENS_SCREEN_LAYER_FIX', (src) => {
  let out = src;
  if (!out.includes('import android.view.SurfaceView')) {
    out = out.replace(
      'import android.view.View\n',
      'import android.view.SurfaceView\nimport android.view.View\n'
    );
    if (!out.includes('import android.view.SurfaceView')) {
      out = out.replace(
        'import android.view.View\r\n',
        'import android.view.SurfaceView\r\nimport android.view.View\r\n'
      );
    }
  }

  out = out.replace(
    /if \(child is WebView\)/,
    '// ANIPLAY_RNSCREENS_SCREEN_LAYER_FIX\n            if (child is WebView || child is SurfaceView)'
  );

  out = out.replace(
    /override fun onDetachedFromWindow\(\) \{\r?\n\s*super\.onDetachedFromWindow\(\)/,
    `override fun onDetachedFromWindow() {
        setTransitioning(false)
        super.onDetachedFromWindow()`
  );

  return out;
});

// 2. Promote Screen hardware layer & notify MainActivity transition tracker symmetrically on BOTH open & close,
// preserve AnimationSet(false) child interpolators + zAdjustment on fragment removal, and give fakeAnimation real duration.
patchFile('stack/views/ScreensCoordinatorLayout.kt', 'ANIPLAY_RNSCREENS_TRANSITION_HOST_V3', (src) => {
  let out = src;
  const hasV1 = out.includes('ANIPLAY_RNSCREENS_TRANSITION_HOST_V1');
  const hasV2 = out.includes('ANIPLAY_RNSCREENS_TRANSITION_HOST_V2');
  if (!hasV1 && !hasV2) {
    if (!out.includes('import android.app.Activity')) {
      out = out.replace(
        'import android.content.Context',
        'import android.app.Activity\nimport android.content.Context'
      );
    }
    if (!out.includes('import java.lang.reflect.Method')) {
      out = out.replace(
        'import android.view.WindowInsets',
        'import android.view.WindowInsets\nimport java.lang.reflect.Method'
      );
    }

    out = out.replace(
      /internal var needsTransitionFinalization = false/,
      `internal var needsTransitionFinalization = false
    private var hasNotifiedTransitionStart = false`
    );

    out = out.replace(
      /override fun onAnimationStart\(animation: Animation\) \{\r?\n\s*fragment\.onViewAnimationStart\(\)\r?\n\s*\}/,
      `override fun onAnimationStart(animation: Animation) {
                fragment.onViewAnimationStart()
            }`
    );

    out = out.replace(
      /override fun onAnimationEnd\(animation: Animation\) \{([\s\S]*?)fragment\.onViewAnimationEnd\(\)\r?\n\s*needsTransitionFinalization = false\r?\n\s*\}/,
      `override fun onAnimationEnd(animation: Animation) {$1fragment.screen.setTransitioning(false)
                notifyHostTransitionState(false, 0L)
                fragment.onViewAnimationEnd()
                needsTransitionFinalization = false
            }`
    );

    out = out.replace(
      /val fakeAnimation = ScreensAnimation\(fragment\)\.apply \{ duration = animation\.duration \}/,
      `// ANIPLAY_RNSCREENS_TRANSITION_HOST_V3
        val durationMs = animation.computeDurationHint()
        if (durationMs > 30L) {
            notifyHostTransitionState(true, durationMs)
            if (!fragment.screen.usesFormSheetPresentation()) {
                fragment.screen.setTransitioning(true)
            }
        }
        val fakeAnimation = ScreensAnimation(fragment).apply { duration = durationMs.coerceAtLeast(animation.duration) }`
    );

    out = out.replace(
      /override fun clearAnimation\(\) \{([\s\S]*?)super\.clearAnimation\(\)\r?\n\s*\}/,
      `override fun clearAnimation() {$1fragment.screen.setTransitioning(false)
        notifyHostTransitionState(false, 0L)
        super.clearAnimation()
    }

    override fun onDetachedFromWindow() {
        fragment.screen.setTransitioning(false)
        notifyHostTransitionState(false, 0L)
        super.onDetachedFromWindow()
    }

    private fun notifyHostTransitionState(active: Boolean, durationMs: Long) {
        if (active) {
            hasNotifiedTransitionStart = true
        } else if (!hasNotifiedTransitionStart) {
            return
        } else {
            hasNotifiedTransitionStart = false
        }
        val activity = fragment.activity ?: return
        val method = resolveTransitionMethod(activity) ?: return
        try {
            method.invoke(activity, System.identityHashCode(this), active, durationMs)
        } catch (_: Throwable) {}
    }

    companion object {
        @Volatile
        private var cachedActivityClassName: String? = null

        @Volatile
        private var cachedTransitionMethod: Method? = null

        @Volatile
        private var methodLookupAttempted = false

        private fun resolveTransitionMethod(activity: Activity): Method? {
            val clsName = activity.javaClass.name
            if (methodLookupAttempted && cachedActivityClassName == clsName) {
                return cachedTransitionMethod
            }
            cachedActivityClassName = clsName
            methodLookupAttempted = true
            cachedTransitionMethod = try {
                activity.javaClass.getMethod(
                    "setNativeTransitionActive",
                    Int::class.javaPrimitiveType,
                    Boolean::class.javaPrimitiveType,
                    Long::class.javaPrimitiveType,
                )
            } catch (_: Throwable) {
                null
            }
            return cachedTransitionMethod
        }
    }`
    );
  } else {
    out = out
      .replace('ANIPLAY_RNSCREENS_TRANSITION_HOST_V1', 'ANIPLAY_RNSCREENS_TRANSITION_HOST_V3')
      .replace('ANIPLAY_RNSCREENS_TRANSITION_HOST_V2', 'ANIPLAY_RNSCREENS_TRANSITION_HOST_V3')
      .replace(
        'val fakeAnimation = ScreensAnimation(fragment).apply { duration = animation.duration }',
        'val fakeAnimation = ScreensAnimation(fragment).apply { duration = durationMs.coerceAtLeast(animation.duration) }'
      );
  }

  out = out.replace(
    /AnimationSet\((?:true|false)\)\s*\.apply \{/,
    `AnimationSet(false)
                .apply {
                    if (animation.zAdjustment != 0) zAdjustment = animation.zAdjustment`
  );
  return out;
});
