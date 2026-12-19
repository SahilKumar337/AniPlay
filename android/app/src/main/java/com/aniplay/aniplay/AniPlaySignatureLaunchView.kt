package com.aniplay.aniplay

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.AnimatorSet
import android.animation.Keyframe
import android.animation.ObjectAnimator
import android.animation.PropertyValuesHolder
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import android.widget.TextView

/**
 * Apple-inspired single-pace cold-launch signature intro running natively via Android
 * hardware-layered views (`LAYER_TYPE_HARDWARE`) so `translationX`, `scaleX`, `scaleY`,
 * and `alpha` composite at locked 60/120fps on Android RenderThread with zero per-frame
 * Canvas allocations, zero cuts, and zero velocity discontinuities.
 *
 * Motion arc (1 continuous unbroken breath, ~1060ms):
 * 1) Centered Play squircle glides smoothly left while resolving `AniPlay` beside it with
 *    a quiet diagonal sapphire specular sheen and soft radial halo.
 * 2) Without stopping or reversing, the entire lockup glides gently forward in depth
 *    (`1.0x -> 1.11x`) while dissolving smoothly into `HomeScreen` emerging from `0.97x`.
 */
class AniPlaySignatureLaunchView(
  context: Context,
  private val onPortalRevealStart: () -> Unit,
  private val onFinished: () -> Unit,
) : FrameLayout(context) {

  private class PlayTriangleVectorView(context: Context) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFFFFFFFF.toInt()
      style = Paint.Style.FILL
    }
    private val triPath = Path()
    private val basePath = Path().apply {
      fun nx(x: Float) = (x - 12f) / 24f
      fun ny(y: Float) = (y - 12f) / 24f
      moveTo(nx(7.8f), ny(4.45f))
      cubicTo(nx(6.8f), ny(3.87f), nx(5.5f), ny(4.59f), nx(5.5f), ny(5.75f))
      lineTo(nx(5.5f), ny(18.25f))
      cubicTo(nx(5.5f), ny(19.41f), nx(6.8f), ny(20.13f), nx(7.8f), ny(19.55f))
      lineTo(nx(18.75f), ny(13.3f))
      cubicTo(nx(19.75f), ny(12.73f), nx(19.75f), ny(11.27f), nx(18.75f), ny(10.7f))
      close()
    }
    private val scaleMatrix = android.graphics.Matrix()

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
      super.onSizeChanged(w, h, oldw, oldh)
      if (w <= 0 || h <= 0) return
      val iconPx = minOf(w, h) * 0.52f
      scaleMatrix.reset()
      scaleMatrix.setScale(iconPx, iconPx)
      scaleMatrix.postTranslate(w * 0.5f, h * 0.5f)
      basePath.transform(scaleMatrix, triPath)
    }

    override fun onDraw(canvas: Canvas) {
      canvas.drawPath(triPath, paint)
    }
  }

  private val density = resources.displayMetrics.density
  private val mainHandler = Handler(Looper.getMainLooper())

  // Apple critically damped / fluid deceleration curves (zero bounce overshoot, zero ease-in lag)
  private val appleFluidOut = PathInterpolator(0.22f, 1.0f, 0.36f, 1.0f)
  private val appleSineOut = PathInterpolator(0.25f, 0.46f, 0.45f, 0.94f)

  private val bgScrimView: View
  private val ambientGlowView: View
  private val lockupGroup: FrameLayout
  private val squircleWrap: FrameLayout
  private val sheenView: View
  private val wordmarkView: TextView

  private val squircleDp = 82f
  private val squirclePx = (squircleDp * density).toInt()
  private val startScale = 1.18f
  private val lockupSquircleScale = 0.86f
  private val gapPx = 14f * density

  private val squircleShiftX: Float
  private val wordmarkTargetX: Float
  private val wordmarkStartOffset = 16f * density

  @Volatile private var started = false
  @Volatile private var revealStarted = false
  @Volatile private var finished = false
  private var activeAnimatorSet: AnimatorSet? = null

  private val revealCallbackTask = Runnable { fireRevealOnce() }

  init {
    isClickable = true
    isFocusable = false
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    clipChildren = false
    clipToPadding = false
    elevation = 1000f
    translationZ = 1000f

    // 1. Deep OLED Void Backdrop (solid color fade, no 10MB full-screen FBO allocation)
    bgScrimView = View(context).apply {
      setBackgroundColor(0xFF04040a.toInt())
    }
    addView(bgScrimView, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    // 2. Quiet Ambient Radial Glow (static GPU bitmap cached once)
    val glowPx = (340f * density).toInt()
    val glowDrawable = GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      gradientType = GradientDrawable.RADIAL_GRADIENT
      gradientRadius = glowPx * 0.5f
      colors = intArrayOf(
        0x5E6C63FF,
        0x249B44F0,
        0x0004040a,
      )
    }
    ambientGlowView = View(context).apply {
      background = glowDrawable
      alpha = 0.22f
      scaleX = 0.86f
      scaleY = 0.86f
      setLayerType(LAYER_TYPE_HARDWARE, null)
    }
    addView(ambientGlowView, LayoutParams(glowPx, glowPx, Gravity.CENTER))

    // 3. Shared Lockup Group (`LAYER_TYPE_NONE` prevents parent FBO re-rasterization while children glide)
    lockupGroup = FrameLayout(context).apply {
      clipChildren = false
      clipToPadding = false
    }
    addView(lockupGroup, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))

    // 4. AniPlay Typography View (Outfit ExtraBold static leaf cached cleanly in GPU texture)
    wordmarkView = TextView(context).apply {
      text = "AniPlay"
      setTextColor(0xFFF2F2F8.toInt())
      setTextSize(TypedValue.COMPLEX_UNIT_DIP, 34f)
      includeFontPadding = false
      letterSpacing = -0.025f
      typeface = try {
        Typeface.createFromAsset(context.assets, "fonts/Outfit_800ExtraBold.ttf")
      } catch (_: Throwable) {
        Typeface.create("sans-serif", Typeface.BOLD)
      }
      alpha = 0f
      scaleX = 0.96f
      scaleY = 0.96f
      setLayerType(LAYER_TYPE_HARDWARE, null)
    }
    val wordWidth = wordmarkView.paint.measureText("AniPlay")
    val scaledSquircleW = squirclePx * lockupSquircleScale
    squircleShiftX = -((gapPx + wordWidth) * 0.5f)
    wordmarkTargetX = ((scaledSquircleW + gapPx) * 0.5f)
    wordmarkView.translationX = wordmarkTargetX + wordmarkStartOffset
    lockupGroup.addView(wordmarkView, LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))

    // 5. Rounded Gradient Squircle (`LAYER_TYPE_NONE` wrapper with `LAYER_TYPE_HARDWARE` leaf textures only)
    val squircleRadius = squirclePx * 0.31f
    val squircleDrawable = GradientDrawable(
      GradientDrawable.Orientation.TL_BR,
      intArrayOf(0xFF6C63FF.toInt(), 0xFF9B44F0.toInt(), 0xFFFF25C5.toInt()),
    ).apply {
      cornerRadius = squircleRadius
      setStroke((1.1f * density).toInt().coerceAtLeast(1), 0x33FFFFFF)
    }
    squircleWrap = FrameLayout(context).apply {
      scaleX = startScale
      scaleY = startScale
      clipToOutline = true
      outlineProvider = object : ViewOutlineProvider() {
        override fun getOutline(view: View, outline: Outline) {
          outline.setRoundRect(0, 0, view.width, view.height, view.width * 0.31f)
        }
      }
    }

    val squircleBgView = View(context).apply {
      background = squircleDrawable
      setLayerType(LAYER_TYPE_HARDWARE, null)
    }
    squircleWrap.addView(squircleBgView, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    val sheenW = (38f * density).toInt()
    val sheenH = (squirclePx * 1.9f).toInt()
    sheenView = View(context).apply {
      background = GradientDrawable(
        GradientDrawable.Orientation.LEFT_RIGHT,
        intArrayOf(0x00FFFFFF, 0x42FFFFFF, 0x00FFFFFF),
      )
      rotation = -26f
      translationX = -squirclePx * 1.2f
      alpha = 0f
      setLayerType(LAYER_TYPE_HARDWARE, null)
    }
    squircleWrap.addView(sheenView, LayoutParams(sheenW, sheenH, Gravity.CENTER))

    val triangleView = PlayTriangleVectorView(context).apply {
      setLayerType(LAYER_TYPE_HARDWARE, null)
    }
    squircleWrap.addView(triangleView, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    lockupGroup.addView(squircleWrap, LayoutParams(squirclePx, squirclePx, Gravity.CENTER))
  }

  private fun areSystemAnimationsEnabled(): Boolean {
    return try {
      val scale = Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        ValueAnimator.areAnimatorsEnabled() && scale > 0.01f
      } else {
        scale > 0.01f
      }
    } catch (_: Throwable) {
      true
    }
  }

  fun startContinuousReveal() {
    if (Looper.myLooper() != Looper.getMainLooper()) {
      mainHandler.post { startContinuousReveal() }
      return
    }
    if (started || finished) return
    started = true

    if (!areSystemAnimationsEnabled()) {
      fireRevealOnce()
      val quickFade = ObjectAnimator.ofFloat(this, ALPHA, 1f, 0f).apply {
        duration = 220L
        interpolator = appleFluidOut
        addListener(object : AnimatorListenerAdapter() {
          override fun onAnimationEnd(animation: Animator) {
            finishAndDetach()
          }
        })
      }
      quickFade.start()
      return
    }

    val anims = ArrayList<Animator>(16)

    // --- Stage A (0 -> 620ms): Continuous horizontal Fluid Unfold ---
    anims += ObjectAnimator.ofFloat(squircleWrap, TRANSLATION_X, 0f, squircleShiftX).apply {
      duration = 580L
      interpolator = appleFluidOut
    }
    anims += ObjectAnimator.ofFloat(squircleWrap, SCALE_X, startScale, lockupSquircleScale).apply {
      duration = 580L
      interpolator = appleFluidOut
    }
    anims += ObjectAnimator.ofFloat(squircleWrap, SCALE_Y, startScale, lockupSquircleScale).apply {
      duration = 580L
      interpolator = appleFluidOut
    }

    // Subtle specular sheen catching glass
    anims += ObjectAnimator.ofFloat(sheenView, TRANSLATION_X, -squirclePx * 1.15f, squirclePx * 1.15f).apply {
      startDelay = 120L
      duration = 500L
      interpolator = appleSineOut
    }
    anims += ObjectAnimator.ofFloat(sheenView, ALPHA, 0f, 1f, 0f).apply {
      startDelay = 120L
      duration = 500L
      interpolator = appleSineOut
    }

    // Ambient violet bloom breathing cleanly in one continuous Keyframe curve (no dual-animator conflict)
    val glowAlphaKf = PropertyValuesHolder.ofKeyframe(
      ALPHA,
      Keyframe.ofFloat(0f, 0.22f),
      Keyframe.ofFloat(0.46f, 0.58f),
      Keyframe.ofFloat(0.60f, 0.56f),
      Keyframe.ofFloat(1f, 0f),
    )
    anims += ObjectAnimator.ofPropertyValuesHolder(ambientGlowView, glowAlphaKf).apply {
      duration = 1040L
      interpolator = appleSineOut
    }
    anims += ObjectAnimator.ofFloat(ambientGlowView, SCALE_X, 0.86f, 1.14f).apply {
      duration = 960L
      interpolator = appleFluidOut
    }
    anims += ObjectAnimator.ofFloat(ambientGlowView, SCALE_Y, 0.86f, 1.14f).apply {
      duration = 960L
      interpolator = appleFluidOut
    }

    // AniPlay wordmark glides softly into place beside squircle (same easing family)
    anims += ObjectAnimator.ofFloat(wordmarkView, ALPHA, 0f, 1f).apply {
      startDelay = 110L
      duration = 450L
      interpolator = appleFluidOut
    }
    anims += ObjectAnimator.ofFloat(wordmarkView, TRANSLATION_X, wordmarkTargetX + wordmarkStartOffset, wordmarkTargetX).apply {
      startDelay = 110L
      duration = 510L
      interpolator = appleFluidOut
    }
    anims += ObjectAnimator.ofFloat(wordmarkView, SCALE_X, 0.96f, 1f).apply {
      startDelay = 110L
      duration = 480L
      interpolator = appleFluidOut
    }
    anims += ObjectAnimator.ofFloat(wordmarkView, SCALE_Y, 0.96f, 1f).apply {
      startDelay = 110L
      duration = 480L
      interpolator = appleFluidOut
    }

    // --- Stage B (560 -> 1080ms): Overlapping Spatial Depth Dissolve (lockup clears cleanly ahead of curtain) ---
    anims += ObjectAnimator.ofFloat(lockupGroup, SCALE_X, 1f, 1.09f).apply {
      startDelay = 560L
      duration = 400L
      interpolator = appleFluidOut
    }
    anims += ObjectAnimator.ofFloat(lockupGroup, SCALE_Y, 1f, 1.09f).apply {
      startDelay = 560L
      duration = 400L
      interpolator = appleFluidOut
    }
    anims += ObjectAnimator.ofFloat(lockupGroup, ALPHA, 1f, 0f).apply {
      startDelay = 560L
      duration = 300L
      interpolator = appleFluidOut
    }
    anims += ObjectAnimator.ofFloat(bgScrimView, ALPHA, 1f, 0f).apply {
      startDelay = 680L
      duration = 400L
      interpolator = appleSineOut
    }

    mainHandler.postDelayed(revealCallbackTask, 620L)

    val set = AnimatorSet().apply {
      playTogether(anims)
      addListener(object : AnimatorListenerAdapter() {
        override fun onAnimationEnd(animation: Animator) {
          finishAndDetach()
        }
      })
    }
    activeAnimatorSet = set
    set.start()
  }

  private fun fireRevealOnce() {
    if (revealStarted) return
    revealStarted = true
    isClickable = false
    try {
      onPortalRevealStart()
    } catch (_: Throwable) {}
  }

  private fun finishAndDetach() {
    if (finished) return
    finished = true
    mainHandler.removeCallbacks(revealCallbackTask)
    activeAnimatorSet?.cancel()
    activeAnimatorSet = null
    fireRevealOnce()
    try {
      onFinished()
    } catch (_: Throwable) {}
    try {
      (parent as? ViewGroup)?.removeView(this)
    } catch (_: Throwable) {}
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    return !revealStarted && !finished
  }

  override fun onDetachedFromWindow() {
    mainHandler.removeCallbacks(revealCallbackTask)
    activeAnimatorSet?.cancel()
    activeAnimatorSet = null
    super.onDetachedFromWindow()
  }
}
