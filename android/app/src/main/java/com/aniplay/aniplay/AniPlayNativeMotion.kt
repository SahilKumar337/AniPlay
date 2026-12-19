package com.aniplay.aniplay

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewParent
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import androidx.annotation.RequiresApi
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.uimanager.PointerEvents
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.views.view.ReactViewGroup
import com.facebook.react.views.view.ReactViewManager
import java.lang.ref.WeakReference
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Single shared Choreographer/ValueAnimator GPU shader shimmer box for loading skeletons.
 * Runs only while at least one skeleton box is visible on screen; 0% CPU when hidden.
 */
class AniPlayShimmerView(context: Context?) : ReactViewGroup(context) {
  var shimmerDark: Boolean = true
    set(value) {
      if (field != value) {
        field = value
        shaderWidth = -1
        invalidate()
      }
    }
  var shimmerRadiusDp: Float = 10f
    set(value) {
      field = value
      invalidate()
    }

  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val shaderMatrix = Matrix()
  private var shader: LinearGradient? = null
  private var shaderWidth: Int = -1

  private fun dpToPx(dp: Float): Float {
    val density = resources?.displayMetrics?.density ?: 3f
    return dp * density
  }

  private fun ensureShader(w: Int) {
    if (w <= 0) return
    if (shader != null && shaderWidth == w) return
    shaderWidth = w
    val baseColor = if (shimmerDark) 0x16FFFFFF else 0x120F172A
    val sweepColor = if (shimmerDark) 0x34FFFFFF else 0x260F172A
    shader = LinearGradient(
      0f,
      0f,
      w.toFloat(),
      0f,
      intArrayOf(baseColor, sweepColor, baseColor),
      floatArrayOf(0f, 0.5f, 1f),
      Shader.TileMode.CLAMP,
    )
    paint.shader = shader
  }

  override fun dispatchDraw(canvas: Canvas) {
    if (width > 0 && height > 0) {
      ensureShader(width)
      val w = width.toFloat()
      val h = height.toFloat()
      val dx = (-w) + (2f * w) * globalShimmerPhase
      shaderMatrix.setTranslate(dx, 0f)
      shader?.setLocalMatrix(shaderMatrix)
      val r = dpToPx(shimmerRadiusDp)
      canvas.drawRoundRect(0f, 0f, w, h, r, r, paint)
      if (sharedAnimator == null && !recheckPosted) {
        recheckPosted = true
        post(recheckVisibilityRunnable)
      }
    }
    super.dispatchDraw(canvas)
  }

  private var recheckPosted: Boolean = false
  private val recheckVisibilityRunnable = Runnable {
    recheckPosted = false
    updateGlobalShimmerTickerState()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    registerShimmerView(this)
  }

  override fun onDetachedFromWindow() {
    if (recheckPosted) {
      removeCallbacks(recheckVisibilityRunnable)
      recheckPosted = false
    }
    unregisterShimmerView(this)
    super.onDetachedFromWindow()
  }

  override fun onVisibilityChanged(changedView: View, visibility: Int) {
    super.onVisibilityChanged(changedView, visibility)
    updateGlobalShimmerTickerState()
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    updateGlobalShimmerTickerState()
  }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    updateGlobalShimmerTickerState()
  }

  companion object {
    private val activeViews = LinkedHashSet<AniPlayShimmerView>()
    private var globalShimmerPhase: Float = 0f
    private var sharedAnimator: ValueAnimator? = null

    private fun isEffectivelyVisible(v: View): Boolean {
      if (!v.isAttachedToWindow || !v.isShown) return false
      var cur: View? = v
      var depth = 0
      while (cur != null && depth < 16) {
        if (cur.visibility != View.VISIBLE || cur.alpha <= 0.01f) return false
        cur = cur.parent as? View
        depth++
      }
      return true
    }

    private fun registerShimmerView(view: AniPlayShimmerView) {
      activeViews.add(view)
      updateGlobalShimmerTickerState()
    }

    private fun unregisterShimmerView(view: AniPlayShimmerView) {
      activeViews.remove(view)
      updateGlobalShimmerTickerState()
    }

    internal fun refreshAllVisibility() {
      updateGlobalShimmerTickerState()
    }

    private fun updateGlobalShimmerTickerState() {
      val snapshot = activeViews.toTypedArray()
      val hasVisible = snapshot.any { isEffectivelyVisible(it) }
      if (hasVisible) {
        if (sharedAnimator == null) {
          sharedAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 1200L
            repeatCount = ValueAnimator.INFINITE
            interpolator = LinearInterpolator()
            addUpdateListener { anim ->
              val next = anim.animatedValue as Float
              if (abs(next - globalShimmerPhase) > 0.002f) {
                globalShimmerPhase = next
                var anyRendered = false
                val viewsNow = activeViews.toTypedArray()
                for (i in viewsNow.indices) {
                  val v = viewsNow[i]
                  if (isEffectivelyVisible(v)) {
                    v.invalidate()
                    anyRendered = true
                  }
                }
                if (!anyRendered) {
                  anim.cancel()
                  if (sharedAnimator === anim) {
                    sharedAnimator = null
                  }
                }
              }
            }
            start()
          }
        } else if (sharedAnimator?.isStarted == false) {
          sharedAnimator?.start()
        }
      } else {
        sharedAnimator?.cancel()
        sharedAnimator = null
      }
    }
  }
}

@ReactModule(name = AniPlayShimmerViewManager.REACT_CLASS)
class AniPlayShimmerViewManager : ReactViewManager() {
  override fun getName(): String = REACT_CLASS

  override fun createViewInstance(context: ThemedReactContext): ReactViewGroup =
    AniPlayShimmerView(context)

  @ReactProp(name = "shimmerDark", defaultBoolean = true)
  fun setShimmerDark(view: ReactViewGroup, isDark: Boolean) {
    (view as? AniPlayShimmerView)?.shimmerDark = isDark
  }

  @ReactProp(name = "shimmerRadius", defaultFloat = 10f)
  fun setShimmerRadius(view: ReactViewGroup, radiusDp: Float) {
    (view as? AniPlayShimmerView)?.shimmerRadiusDp = radiusDp
  }

  companion object {
    const val REACT_CLASS = "AniPlayShimmerView"
  }
}

/**
 * Lightweight blur source container: performs ZERO secondary offscreen full-tree recording
 * during normal dispatchDraw, and only signals linked scoped blur capsules when its visible
 * subtree invalidates outside an active screen transition.
 */
class AniPlayBlurSourceView(context: Context?) : ReactViewGroup(context) {
  var sourceId: String = DEFAULT_SOURCE_ID
    set(value) {
      val normalized = value.ifBlank { DEFAULT_SOURCE_ID }
      if (field != normalized) {
        if (isAttachedToWindow) unregisterSource(field, this)
        field = normalized
        if (isAttachedToWindow) registerSource(field, this)
      }
    }

  private val childClipRect = Rect()

  @Volatile
  internal var isDrawingIntoScopedBlur: Boolean = false

  @Volatile
  internal var sourceEpoch: Long = 0L

  internal fun bumpEpoch() {
    if (!isDrawingIntoScopedBlur) {
      sourceEpoch++
    }
  }

  internal fun drawStripIntersectingChildren(
    canvas: Canvas,
    relX: Float,
    relY: Float,
    w: Float,
    h: Float,
  ) {
    background?.let { bg ->
      bg.setBounds(0, 0, width, height)
      bg.draw(canvas)
    }
    val right = relX + w
    val bottom = relY + h
    val drawTime = drawingTime
    for (i in 0 until childCount) {
      val child = getChildAt(i) ?: continue
      if (child.visibility != View.VISIBLE || child.alpha <= 0.01f) continue
      child.getHitRect(childClipRect)
      if (
        childClipRect.right <= relX ||
        childClipRect.left >= right ||
        childClipRect.bottom <= relY ||
        childClipRect.top >= bottom
      ) {
        continue
      }
      drawChild(canvas, child, drawTime)
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    registerSource(sourceId, this)
    if (!MainActivity.isTransitionActive) {
      AniPlayScopedBlurView.onSourceContentChanged(sourceId)
    } else {
      AniPlayScopedBlurView.markDirtyIfTransitioning(sourceId)
    }
  }

  override fun onDetachedFromWindow() {
    unregisterSource(sourceId, this)
    super.onDetachedFromWindow()
  }

  override fun dispatchDraw(canvas: Canvas) {
    super.dispatchDraw(canvas)
    if (!isDrawingIntoScopedBlur) {
      sourceEpoch++
    }
  }

  override fun onDescendantInvalidated(child: View, target: View) {
    super.onDescendantInvalidated(child, target)
    if (isDrawingIntoScopedBlur) return
    if (MainActivity.isTransitionActive) {
      sourceEpoch++
      AniPlayScopedBlurView.markDirtyIfTransitioning(sourceId)
      return
    }
    if (AniPlayHeroPagerView.isTargetAboveBlur(target, AniPlayScopedBlurView.minCapsuleTopY(sourceId))) {
      return
    }
    var cur: View? = target
    while (cur != null && cur !== this) {
      if (cur.visibility != View.VISIBLE || cur.alpha <= 0.01f) return
      cur = cur.parent as? View
    }
    if (child.visibility != View.VISIBLE || child.alpha <= 0.01f) return
    if (AniPlayScopedBlurView.onSourceContentChanged(sourceId, target)) {
      sourceEpoch++
    }
  }

  @Suppress("DEPRECATION")
  override fun invalidateChildInParent(location: IntArray?, dirty: Rect?): ViewParent? {
    val parent = super.invalidateChildInParent(location, dirty)
    if (!isDrawingIntoScopedBlur) {
      if (MainActivity.isTransitionActive) {
        sourceEpoch++
        AniPlayScopedBlurView.markDirtyIfTransitioning(sourceId)
      } else if (AniPlayScopedBlurView.onSourceContentChanged(sourceId, null)) {
        sourceEpoch++
      }
    }
    return parent
  }

  companion object {
    const val DEFAULT_SOURCE_ID = "main_tabs"
    private val sources = HashMap<String, WeakReference<AniPlayBlurSourceView>>()

    private fun registerSource(id: String, view: AniPlayBlurSourceView) {
      sources[id] = WeakReference(view)
    }

    private fun unregisterSource(id: String, view: AniPlayBlurSourceView) {
      if (sources[id]?.get() === view) {
        sources.remove(id)
      }
    }

    internal fun findSource(id: String): AniPlayBlurSourceView? = sources[id]?.get()
  }
}

@ReactModule(name = AniPlayBlurSourceViewManager.REACT_CLASS)
class AniPlayBlurSourceViewManager : ReactViewManager() {
  override fun getName(): String = REACT_CLASS

  override fun createViewInstance(context: ThemedReactContext): ReactViewGroup =
    AniPlayBlurSourceView(context)

  @ReactProp(name = "sourceId")
  fun setSourceId(view: ReactViewGroup, sourceId: String?) {
    (view as? AniPlayBlurSourceView)?.sourceId = sourceId ?: AniPlayBlurSourceView.DEFAULT_SOURCE_ID
  }

  companion object {
    const val REACT_CLASS = "AniPlayBlurSourceView"
  }
}

@RequiresApi(Build.VERSION_CODES.S)
private class ScopedBlurApi31Renderer {
  private val contentNode = RenderNode("AniPlayScopedBlurContent").apply {
    setClipToBounds(true)
  }
  private var lastRadiusPx: Float = -1f
  private var scaledW: Int = 0
  private var scaledH: Int = 0
  private var hasValidSnapshot: Boolean = false
  private val srcLoc = IntArray(2)
  private val dstLoc = IntArray(2)

  fun hasSnapshot(): Boolean = hasValidSnapshot && contentNode.hasDisplayList()

  fun invalidateSnapshot() {
    hasValidSnapshot = false
  }

  fun release() {
    hasValidSnapshot = false
    contentNode.discardDisplayList()
  }

  fun capture(source: AniPlayBlurSourceView, target: View, blurRadiusDp: Float, fallbackColor: Int) {
    val w = target.width
    val h = target.height
    if (w <= 0 || h <= 0 || source.width <= 0 || source.height <= 0) return

    val scale = 0.18f
    val nextScaledW = (w * scale).toInt().coerceAtLeast(1)
    val nextScaledH = (h * scale).toInt().coerceAtLeast(1)
    val density = target.resources?.displayMetrics?.density ?: 3f
    val rawRadiusPx = (blurRadiusDp * density).coerceIn(2f, 72f)
    val scaledRadiusPx = (rawRadiusPx * scale).coerceAtLeast(1f)

    if (!hasValidSnapshot || abs(scaledRadiusPx - lastRadiusPx) > 0.25f || nextScaledW != scaledW || nextScaledH != scaledH) {
      lastRadiusPx = scaledRadiusPx
      contentNode.setRenderEffect(
        RenderEffect.createBlurEffect(scaledRadiusPx, scaledRadiusPx, Shader.TileMode.CLAMP),
      )
    }

    scaledW = nextScaledW
    scaledH = nextScaledH
    source.getLocationInWindow(srcLoc)
    target.getLocationInWindow(dstLoc)
    val relX = (dstLoc[0] - srcLoc[0]).toFloat()
    val relY = (dstLoc[1] - srcLoc[1]).toFloat()

    contentNode.setPosition(0, 0, nextScaledW, nextScaledH)
    val rec = contentNode.beginRecording(nextScaledW, nextScaledH)
    source.isDrawingIntoScopedBlur = true
    try {
      rec.drawColor(fallbackColor)
      rec.scale(nextScaledW.toFloat() / w.toFloat(), nextScaledH.toFloat() / h.toFloat())
      rec.translate(-relX, -relY)
      rec.clipRect(relX, relY, relX + w.toFloat(), relY + h.toFloat())
      source.drawStripIntersectingChildren(rec, relX, relY, w.toFloat(), h.toFloat())
      hasValidSnapshot = true
    } catch (_: Throwable) {
      // Keep last cached snapshot or fall through cleanly to scrim
    } finally {
      source.isDrawingIntoScopedBlur = false
      contentNode.endRecording()
    }
  }

  fun draw(canvas: Canvas, width: Int, height: Int) {
    if (!hasValidSnapshot || !canvas.isHardwareAccelerated || scaledW <= 0 || scaledH <= 0) return
    if (!contentNode.hasDisplayList()) return
    canvas.save()
    canvas.scale(width.toFloat() / scaledW.toFloat(), height.toFloat() / scaledH.toFloat())
    canvas.drawRenderNode(contentNode)
    canvas.restore()
  }
}

/**
 * Capsule-scoped hardware blur surface (API 31+, 0.20x downscaled RenderNode).
 * Captures ONLY the sibling capsule strip from AniPlayBlurSourceView (zero full-tree recording)
 * and automatically freezes its cached RenderNode during stack transitions.
 */
class AniPlayScopedBlurView(context: Context?) : ReactViewGroup(context) {
  var sourceId: String = AniPlayBlurSourceView.DEFAULT_SOURCE_ID
    set(value) {
      val normalized = value.ifBlank { AniPlayBlurSourceView.DEFAULT_SOURCE_ID }
      if (field != normalized) {
        if (isAttachedToWindow) unregisterScopedBlur(field, this)
        field = normalized
        capturedEpoch = -1L
        if (isAttachedToWindow) {
          registerScopedBlur(field, this)
          requestDelayedCapture(true)
        }
      }
    }

  var blurRadiusDp: Float = 16f
    set(value) {
      if (abs(field - value) > 0.25f) {
        field = value
        capturedEpoch = -1L
        requestDelayedCapture(true)
      }
    }

  var paused: Boolean = false
    set(value) {
      if (field != value) {
        field = value
        if (!value) {
          if (MainActivity.isTransitionActive && api31Renderer?.hasSnapshot() == true) {
            dirtyDuringTransition = true
          } else {
            capturedEpoch = -1L
            forceImmediateCapture = true
            requestDelayedCapture(true)
          }
        } else {
          pendingCapture = false
          queuedFrameCapture = false
          mainHandler.removeCallbacks(trailingCaptureTask)
        }
      }
    }

  var isDark: Boolean = true
    set(value) {
      if (field != value) {
        field = value
        capturedEpoch = -1L
        forceImmediateCapture = true
        requestDelayedCapture(true)
      }
    }

  private val api31Renderer: ScopedBlurApi31Renderer? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) ScopedBlurApi31Renderer() else null

  private var capturedEpoch: Long = -1L
  private var forceImmediateCapture: Boolean = false
  private var dirtyDuringTransition: Boolean = false
  private var lastCaptureMs: Long = 0L
  private var pendingCapture: Boolean = false
  private var queuedFrameCapture: Boolean = false
  private val windowLoc = IntArray(2)
  private var windowLeft: Int = 0
  private var windowTop: Int = -1
  private var windowRight: Int = 0
  private var windowBottom: Int = -1

  internal fun updateWindowStripBounds() {
    if (!isAttachedToWindow || width <= 0 || height <= 0) return
    getLocationInWindow(windowLoc)
    windowLeft = windowLoc[0]
    windowTop = windowLoc[1]
    windowRight = windowLoc[0] + width
    windowBottom = windowLoc[1] + height
  }

  internal fun overlapsWindowRect(l: Int, t: Int, r: Int, b: Int): Boolean {
    if (windowTop < 0 || windowBottom <= windowTop || width <= 0 || height <= 0) {
      return true
    }
    return r > windowLeft && l < windowRight && b > windowTop && t < windowBottom
  }

  private val trailingCaptureTask = Runnable {
    pendingCapture = false
    if (canRefreshNow()) {
      queuedFrameCapture = true
      postInvalidateOnAnimation()
    }
  }

  private fun canRefreshNow(allowInitialWhileTransitioning: Boolean = false): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
      !isAttachedToWindow ||
      !isShown ||
      paused ||
      width <= 0 ||
      height <= 0
    ) {
      return false
    }
    if (MainActivity.isTransitionActive) {
      val hasSnap = api31Renderer?.hasSnapshot() == true
      if (hasSnap || !allowInitialWhileTransitioning) {
        dirtyDuringTransition = true
        return false
      }
    }
    return true
  }

  internal fun invalidateImmediately() {
    if (MainActivity.isTransitionActive && api31Renderer?.hasSnapshot() == true) {
      dirtyDuringTransition = true
      return
    }
    capturedEpoch = -1L
    forceImmediateCapture = true
    if (!canRefreshNow(allowInitialWhileTransitioning = true)) return
    pendingCapture = false
    queuedFrameCapture = true
    mainHandler.removeCallbacks(trailingCaptureTask)
    invalidate()
  }

  internal fun requestDelayedCapture(immediate: Boolean = false) {
    val allowInitial = immediate && (api31Renderer?.hasSnapshot() != true)
    if (!canRefreshNow(allowInitial)) return
    val now = SystemClock.uptimeMillis()
    val elapsed = now - lastCaptureMs
    if (immediate) {
      forceImmediateCapture = true
      pendingCapture = false
      queuedFrameCapture = true
      mainHandler.removeCallbacks(trailingCaptureTask)
      invalidate()
      return
    }
    if (queuedFrameCapture || pendingCapture) return
    if (elapsed >= CAPTURE_MIN_INTERVAL_MS) {
      queuedFrameCapture = true
      postInvalidateOnAnimation()
    } else {
      pendingCapture = true
      mainHandler.postDelayed(
        trailingCaptureTask,
        (CAPTURE_MIN_INTERVAL_MS - elapsed).coerceIn(4L, CAPTURE_MIN_INTERVAL_MS),
      )
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    registerScopedBlur(sourceId, this)
    capturedEpoch = -1L
    requestDelayedCapture(true)
  }

  override fun onDetachedFromWindow() {
    pendingCapture = false
    queuedFrameCapture = false
    dirtyDuringTransition = false
    mainHandler.removeCallbacks(trailingCaptureTask)
    unregisterScopedBlur(sourceId, this)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      api31Renderer?.release()
    }
    super.onDetachedFromWindow()
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    super.onLayout(changed, l, t, r, b)
    updateWindowStripBounds()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    updateWindowStripBounds()
    if (w != oldw || h != oldh) {
      capturedEpoch = -1L
      requestDelayedCapture(true)
    }
  }

  override fun onVisibilityChanged(changedView: View, visibility: Int) {
    super.onVisibilityChanged(changedView, visibility)
    if (visibility == View.VISIBLE && !paused) {
      if (MainActivity.isTransitionActive && api31Renderer?.hasSnapshot() == true) {
        dirtyDuringTransition = true
      } else {
        requestDelayedCapture(true)
      }
    }
  }

  override fun dispatchDraw(canvas: Canvas) {
    queuedFrameCapture = false
    updateWindowStripBounds()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && api31Renderer != null && width > 0 && height > 0) {
      val source = AniPlayBlurSourceView.findSource(sourceId)
      if (source != null && canRefreshNow(allowInitialWhileTransitioning = true)) {
        val epoch = source.sourceEpoch
        val now = SystemClock.uptimeMillis()
        val needsUrgent = forceImmediateCapture || capturedEpoch == -1L
        if (needsUrgent || (capturedEpoch != epoch && now - lastCaptureMs >= CAPTURE_MIN_INTERVAL_MS)) {
          val fallbackColor = if (isDark) 0xFF0C0E1A.toInt() else 0xFFF6F8FF.toInt()
          api31Renderer.capture(source, this, blurRadiusDp, fallbackColor)
          capturedEpoch = epoch
          forceImmediateCapture = false
          dirtyDuringTransition = false
          lastCaptureMs = now
        }
      }
      api31Renderer.draw(canvas, width, height)
    }
    super.dispatchDraw(canvas)
  }

  companion object {
    private const val CAPTURE_MIN_INTERVAL_MS = 12L
    private val mainHandler = Handler(Looper.getMainLooper())
    private val scopedViews = HashMap<String, MutableList<WeakReference<AniPlayScopedBlurView>>>()
    private val sharedTargetLoc = IntArray(2)

    internal fun beginTabTransitionFreeze(@Suppress("UNUSED_PARAMETER") durationMs: Long) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
      invalidateAllImmediate()
    }

    private fun registerScopedBlur(id: String, view: AniPlayScopedBlurView) {
      val list = scopedViews.getOrPut(id) { ArrayList() }
      list.removeAll { val cur = it.get(); cur == null || cur === view }
      list.add(WeakReference(view))
    }

    private fun unregisterScopedBlur(id: String, view: AniPlayScopedBlurView) {
      val list = scopedViews[id] ?: return
      list.removeAll { val cur = it.get(); cur == null || cur === view }
      if (list.isEmpty()) scopedViews.remove(id)
    }

    internal fun minCapsuleTopY(id: String): Int {
      val list = scopedViews[id] ?: return Int.MAX_VALUE
      var minTop = Int.MAX_VALUE
      for (i in list.indices) {
        val v = list[i].get() ?: continue
        if (!v.isAttachedToWindow || !v.isShown) continue
        val top = v.windowTop
        if (top in 1 until minTop) {
          minTop = top
        }
      }
      return minTop
    }

    internal fun onSourceContentChanged(id: String, target: View? = null): Boolean {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false
      val list = scopedViews[id] ?: return false
      var hasTargetRect = false
      var tL = 0
      var tT = 0
      var tR = 0
      var tB = 0
      if (
        target != null &&
        target !is AniPlayBlurSourceView &&
        target.isAttachedToWindow &&
        target.width > 0 &&
        target.height > 0
      ) {
        target.getLocationInWindow(sharedTargetLoc)
        tL = sharedTargetLoc[0]
        tT = sharedTargetLoc[1]
        tR = tL + target.width
        tB = tT + target.height
        hasTargetRect = true
      }
      var anyOverlaps = false
      val iter = list.iterator()
      while (iter.hasNext()) {
        val v = iter.next().get()
        if (v == null) {
          iter.remove()
        } else if (!hasTargetRect || v.overlapsWindowRect(tL, tT, tR, tB)) {
          anyOverlaps = true
          v.requestDelayedCapture(false)
        }
      }
      return anyOverlaps
    }

    internal fun markDirtyIfTransitioning(id: String) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
      val list = scopedViews[id] ?: return
      for (i in list.indices) {
        list[i].get()?.dirtyDuringTransition = true
      }
    }

    internal fun invalidateAllImmediate() {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
      scopedViews.values.forEach { list ->
        val iter = list.iterator()
        while (iter.hasNext()) {
          val v = iter.next().get()
          if (v == null) {
            iter.remove()
          } else {
            v.invalidateImmediately()
          }
        }
      }
    }

    internal fun notifyTransitionSettled() {
      val run = Runnable {
        AniPlayShimmerView.refreshAllVisibility()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return@Runnable
        scopedViews.entries.forEach { (id, list) ->
          val srcEpoch = AniPlayBlurSourceView.findSource(id)?.sourceEpoch
          val iter = list.iterator()
          while (iter.hasNext()) {
            val v = iter.next().get()
            if (v == null) {
              iter.remove()
            } else if (
              v.dirtyDuringTransition ||
              v.api31Renderer?.hasSnapshot() != true ||
              (srcEpoch != null && v.capturedEpoch != srcEpoch)
            ) {
              v.dirtyDuringTransition = false
              v.invalidateImmediately()
            }
          }
        }
      }
      if (Looper.myLooper() == Looper.getMainLooper()) {
        run.run()
      } else {
        mainHandler.post(run)
      }
    }
  }
}

@ReactModule(name = AniPlayScopedBlurViewManager.REACT_CLASS)
class AniPlayScopedBlurViewManager : ReactViewManager() {
  override fun getName(): String = REACT_CLASS

  override fun createViewInstance(context: ThemedReactContext): ReactViewGroup =
    AniPlayScopedBlurView(context)

  @ReactProp(name = "sourceId")
  fun setSourceId(view: ReactViewGroup, sourceId: String?) {
    (view as? AniPlayScopedBlurView)?.sourceId = sourceId ?: AniPlayBlurSourceView.DEFAULT_SOURCE_ID
  }

  @ReactProp(name = "blurRadius", defaultFloat = 16f)
  fun setBlurRadius(view: ReactViewGroup, radius: Float) {
    (view as? AniPlayScopedBlurView)?.blurRadiusDp = radius
  }

  @ReactProp(name = "paused", defaultBoolean = false)
  fun setPaused(view: ReactViewGroup, paused: Boolean) {
    (view as? AniPlayScopedBlurView)?.paused = paused
  }

  @ReactProp(name = "isDark", defaultBoolean = true)
  fun setIsDark(view: ReactViewGroup, isDark: Boolean) {
    (view as? AniPlayScopedBlurView)?.isDark = isDark
  }

  companion object {
    const val REACT_CLASS = "AniPlayScopedBlurView"
  }
}

/**
 * Hardware-layer GPU alpha crossfade container for persistent tab screens.
 * Uses View.INVISIBLE (not View.GONE) when settled inactive so Yoga layout & scroll offsets
 * remain intact with zero relayout while Android skips draw/invalidation traversal for hidden tabs.
 */
class AniPlayTabSceneView(context: Context?) : ReactViewGroup(context) {
  var crossfadeDurationMs: Long = 0L
  var appearAnimated: Boolean = false

  private var initialized: Boolean = false
  private var isTabActiveState: Boolean = false
  private var hidePosted: Boolean = false

  init {
    outlineProvider = null
    pointerEvents = PointerEvents.NONE
  }

  private val settleHiddenRunnable = Runnable {
    hidePosted = false
    if (!isTabActiveState) {
      pointerEvents = PointerEvents.NONE
      visibility = View.INVISIBLE
      alpha = 0f
      translationZ = 0f
      setLayerType(View.LAYER_TYPE_NONE, null)
    }
    if (lastBackgroundScene?.get() === this) {
      lastBackgroundScene = null
    }
  }

  private fun cancelPendingHide() {
    if (hidePosted) {
      sharedHandler.removeCallbacks(settleHiddenRunnable)
      hidePosted = false
    }
  }

  internal fun extendBackgroundHold(holdMs: Long) {
    if (isTabActiveState || visibility != View.VISIBLE) return
    cancelPendingHide()
    hidePosted = true
    sharedHandler.postDelayed(settleHiddenRunnable, holdMs)
  }

  internal fun hideImmediatelyAsBackground() {
    cancelPendingHide()
    animate().cancel()
    if (!isTabActiveState) {
      pointerEvents = PointerEvents.NONE
      visibility = View.INVISIBLE
      alpha = 0f
      translationZ = 0f
      setLayerType(View.LAYER_TYPE_NONE, null)
    }
  }

  fun setTabActive(active: Boolean) {
    val nextPointerEvents = if (active) PointerEvents.BOX_NONE else PointerEvents.NONE
    if (pointerEvents != nextPointerEvents) {
      pointerEvents = nextPointerEvents
    }

    val animatorsEnabled = areAnimatorsEnabled(context)
    val effDuration = if (animatorsEnabled) crossfadeDurationMs else 0L

    if (!initialized) {
      initialized = true
      isTabActiveState = active
      animate().cancel()
      cancelPendingHide()
      val isLazySwitchMount = active && (appearAnimated || hasColdInitialSceneMounted)
      if (active) {
        hasColdInitialSceneMounted = true
      }
      if (isLazySwitchMount && effDuration > 0L) {
        AniPlayScopedBlurView.beginTabTransitionFreeze(effDuration + 35L)
        keepLatestBackgroundAligned(this, effDuration + 16L)
        visibility = View.VISIBLE
        alpha = 0f
        translationZ = 2f
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        if (isHardwareAccelerated) {
          setLayerType(View.LAYER_TYPE_HARDWARE, null)
        }
        animate()
          .alpha(1f)
          .setDuration(effDuration)
          .setInterpolator(TAB_FADE_INTERP)
          .withEndAction {
            setLayerType(View.LAYER_TYPE_NONE, null)
            if (isTabActiveState) {
              alpha = 1f
              AniPlayBlurSourceView.findSource(AniPlayBlurSourceView.DEFAULT_SOURCE_ID)?.bumpEpoch()
              AniPlayScopedBlurView.invalidateAllImmediate()
              AniPlayShimmerView.refreshAllVisibility()
            }
          }
          .start()
        sharedHandler.postDelayed({ AniPlayShimmerView.refreshAllVisibility() }, 32L)
      } else {
        setLayerType(View.LAYER_TYPE_NONE, null)
        if (active) {
          visibility = View.VISIBLE
          alpha = 1f
          translationZ = 2f
          importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
          AniPlayBlurSourceView.findSource(AniPlayBlurSourceView.DEFAULT_SOURCE_ID)?.bumpEpoch()
          AniPlayScopedBlurView.invalidateAllImmediate()
          AniPlayShimmerView.refreshAllVisibility()
        } else {
          visibility = View.INVISIBLE
          alpha = 0f
          translationZ = 0f
          importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
      }
      return
    }

    if (isTabActiveState == active) return
    isTabActiveState = active
    animate().cancel()
    cancelPendingHide()

    if (active) {
      hasColdInitialSceneMounted = true
      if (effDuration > 0L) {
        AniPlayScopedBlurView.beginTabTransitionFreeze(effDuration + 35L)
        keepLatestBackgroundAligned(this, effDuration + 16L)
      }
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
      visibility = View.VISIBLE
      translationZ = 2f
      if (effDuration <= 0L || alpha >= 0.99f) {
        setLayerType(View.LAYER_TYPE_NONE, null)
        alpha = 1f
        AniPlayBlurSourceView.findSource(AniPlayBlurSourceView.DEFAULT_SOURCE_ID)?.bumpEpoch()
        AniPlayScopedBlurView.invalidateAllImmediate()
        AniPlayShimmerView.refreshAllVisibility()
      } else {
        if (isHardwareAccelerated) {
          setLayerType(View.LAYER_TYPE_HARDWARE, null)
        }
        animate()
          .alpha(1f)
          .setDuration(effDuration)
          .setInterpolator(TAB_FADE_INTERP)
          .withEndAction {
            setLayerType(View.LAYER_TYPE_NONE, null)
            if (isTabActiveState) {
              alpha = 1f
              AniPlayBlurSourceView.findSource(AniPlayBlurSourceView.DEFAULT_SOURCE_ID)?.bumpEpoch()
              AniPlayScopedBlurView.invalidateAllImmediate()
              AniPlayShimmerView.refreshAllVisibility()
            }
          }
          .start()
        sharedHandler.postDelayed({ AniPlayShimmerView.refreshAllVisibility() }, 32L)
      }
    } else {
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      setLayerType(View.LAYER_TYPE_NONE, null)
      translationZ = 0f
      // Keep the prior active tab opaque underneath while the incoming tab fades over it (zero dark seam)
      if (effDuration > 0L && visibility == View.VISIBLE && alpha >= 0.92f) {
        val prev = lastBackgroundScene?.get()
        if (prev != null && prev !== this) {
          prev.hideImmediatelyAsBackground()
        }
        lastBackgroundScene = WeakReference(this)
        hidePosted = true
        sharedHandler.postDelayed(settleHiddenRunnable, effDuration + 16L)
      } else {
        visibility = View.INVISIBLE
        alpha = 0f
      }
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    refreshAnimatorsEnabled(context)
    attachedSceneCount++
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (hasWindowFocus) {
      refreshAnimatorsEnabled(context)
    }
  }

  override fun onDetachedFromWindow() {
    cancelPendingHide()
    animate().cancel()
    setLayerType(View.LAYER_TYPE_NONE, null)
    if (lastBackgroundScene?.get() === this) {
      lastBackgroundScene = null
    }
    attachedSceneCount = (attachedSceneCount - 1).coerceAtLeast(0)
    if (attachedSceneCount == 0) {
      hasColdInitialSceneMounted = false
    }
    super.onDetachedFromWindow()
  }

  companion object {
    private val TAB_FADE_INTERP = PathInterpolator(0.22f, 1f, 0.36f, 1f)
    private val sharedHandler = Handler(Looper.getMainLooper())
    private var lastBackgroundScene: WeakReference<AniPlayTabSceneView>? = null
    private var hasColdInitialSceneMounted: Boolean = false
    private var attachedSceneCount: Int = 0
    @Volatile
    private var cachedAnimatorsEnabled: Boolean? = null

    private fun refreshAnimatorsEnabled(context: Context?) {
      try {
        val resolver = context?.contentResolver ?: return
        cachedAnimatorsEnabled = android.provider.Settings.Global.getFloat(
          resolver,
          android.provider.Settings.Global.ANIMATOR_DURATION_SCALE,
          1f,
        ) > 0f
      } catch (_: Throwable) {}
    }

    private fun areAnimatorsEnabled(context: Context?): Boolean {
      cachedAnimatorsEnabled?.let { return it }
      refreshAnimatorsEnabled(context)
      return cachedAnimatorsEnabled ?: true
    }

    private fun keepLatestBackgroundAligned(incoming: AniPlayTabSceneView, holdMs: Long) {
      val bg = lastBackgroundScene?.get() ?: return
      if (bg !== incoming) {
        bg.extendBackgroundHold(holdMs)
      }
    }
  }
}

@ReactModule(name = AniPlayTabSceneViewManager.REACT_CLASS)
class AniPlayTabSceneViewManager : ReactViewManager() {
  override fun getName(): String = REACT_CLASS

  override fun createViewInstance(context: ThemedReactContext): ReactViewGroup =
    AniPlayTabSceneView(context)

  @ReactProp(name = "crossfadeDuration", defaultInt = 0)
  fun setCrossfadeDuration(view: ReactViewGroup, durationMs: Int) {
    (view as? AniPlayTabSceneView)?.crossfadeDurationMs = durationMs.toLong().coerceIn(0L, 400L)
  }

  @ReactProp(name = "appearAnimated", defaultBoolean = false)
  fun setAppearAnimated(view: ReactViewGroup, appear: Boolean) {
    (view as? AniPlayTabSceneView)?.appearAnimated = appear
  }

  @ReactProp(name = "tabActive", defaultBoolean = false)
  fun setTabActive(view: ReactViewGroup, active: Boolean) {
    (view as? AniPlayTabSceneView)?.setTabActive(active)
  }

  companion object {
    const val REACT_CLASS = "AniPlayTabSceneView"
  }
}

/**
 * Native Android GPU-layered circular Hero Carousel Pager (`60/90/120Hz` ValueAnimator +
 * View.REQUESTED_FRAME_RATE_CATEGORY_HIGH + 2-slide RenderNode hardware compositing +
 * locked-sync Canvas dot pill indicator). Eliminates Reanimated per-frame reflection,
 * JS interval wakeups, and multi-slide gradient/SVG full-strip overdraw.
 */
class AniPlayHeroPagerView(context: Context?) : ReactViewGroup(context) {
  var autoPlayEnabled: Boolean = true
    set(value) {
      if (field != value) {
        field = value
        if (value) {
          scheduleAutoAdvance(intervalMs)
        } else {
          cancelPendingAutoAdvance()
        }
      }
    }

  var intervalMs: Long = 6500L
    set(value) {
      val clamped = value.coerceIn(1500L, 30000L)
      if (field != clamped) {
        field = clamped
        if (autoPlayEnabled) {
          scheduleAutoAdvance(clamped)
        }
      }
    }

  var transitionDurationMs: Long = 520L
    set(value) {
      field = value.coerceIn(160L, 1200L)
    }

  var reducedMotionEnabled: Boolean = false
    set(value) {
      if (field != value) {
        field = value
        if (value) {
          cancelPendingAutoAdvance()
        } else {
          scheduleAutoAdvance(intervalMs)
        }
      }
    }

  var isDarkMode: Boolean = true
    set(value) {
      if (field != value) {
        field = value
        invalidate()
      }
    }

  var accentColorInt: Int = Color.parseColor("#6C63FF")
    set(value) {
      if (field != value) {
        field = value
        invalidate()
      }
    }

  var showDotsEnabled: Boolean = true
    set(value) {
      if (field != value) {
        field = value
        invalidate()
      }
    }

  private var lastResetToken: Int = 0
  private var currentIndex: Int = 0
  private var offsetPx: Float = 0f

  private var activeAnimator: ValueAnimator? = null
  private var animatorCancelled: Boolean = false
  private var prewarmPending: Boolean = false
  private var autoAdvancePosted: Boolean = false
  private var cooldownUntilMs: Long = 0L

  private var animCurChild: View? = null
  private var animOtherChild: View? = null
  private var animOtherDir: Int = 1

  private val density: Float = resources?.displayMetrics?.density ?: 3f
  private val touchSlop: Float =
    (context?.let { ViewConfiguration.get(it).scaledTouchSlop } ?: 24).toFloat().coerceAtLeast(8f)

  private var downX: Float = 0f
  private var downY: Float = 0f
  private var lastX: Float = 0f
  private var activePointerId: Int = MotionEvent.INVALID_POINTER_ID
  private var gestureDecided: Boolean = false
  private var isDragging: Boolean = false
  private var velocityTracker: VelocityTracker? = null

  private val visibleRect = Rect()
  private val capsuleRect = RectF()
  private val dotRect = RectF()
  private val pillRect = RectF()

  private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val pillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }

  private var cachedWindowBottom: Int = Int.MAX_VALUE
  private val locBuf = IntArray(2)

  init {
    clipChildren = true
    clipToPadding = true
    outlineProvider = null
    isMotionEventSplittingEnabled = false
  }

  fun setResetToken(token: Int) {
    if (token != lastResetToken) {
      lastResetToken = token
      cancelActiveMotion(snapToRest = true)
      currentIndex = 0
      offsetPx = 0f
      cooldownUntilMs = 0L
      applySlideStates(useHardwareLayers = false)
      invalidate()
      scheduleAutoAdvance(1400L)
    }
  }

  private fun setHighFrameRateActive(active: Boolean) {
    if (Build.VERSION.SDK_INT >= 35) {
      val targetRate = if (active) {
        View.REQUESTED_FRAME_RATE_CATEGORY_HIGH
      } else {
        View.REQUESTED_FRAME_RATE_CATEGORY_DEFAULT
      }
      if (requestedFrameRate != targetRate) {
        requestedFrameRate = targetRate
      }
      animCurChild?.let { v ->
        if (v.requestedFrameRate != targetRate) v.requestedFrameRate = targetRate
      }
      animOtherChild?.let { v ->
        if (v.requestedFrameRate != targetRate) v.requestedFrameRate = targetRate
      }
    }
  }

  private fun setHardwareLayerEnabled(view: View?, enabled: Boolean) {
    if (view == null) return
    val targetType = if (enabled && isHardwareAccelerated) View.LAYER_TYPE_HARDWARE else View.LAYER_TYPE_NONE
    if (view.layerType != targetType) {
      view.setLayerType(targetType, null)
    }
  }

  private fun isEffectivelyVisibleOnScreen(): Boolean {
    if (!isAttachedToWindow || !isShown || !hasWindowFocus() || width <= 0 || height <= 0) {
      return false
    }
    var cur: View? = this
    var depth = 0
    while (cur != null && depth < 16) {
      if (cur.visibility != View.VISIBLE || cur.alpha <= 0.01f) return false
      cur = cur.parent as? View
      depth++
    }
    if (!getGlobalVisibleRect(visibleRect)) return false
    return visibleRect.height() >= (height * 0.25f).toInt().coerceAtLeast(1)
  }

  private fun updateWindowBottomCache() {
    if (!isAttachedToWindow || height <= 0) {
      cachedWindowBottom = Int.MAX_VALUE
      return
    }
    getLocationInWindow(locBuf)
    cachedWindowBottom = locBuf[1] + height
  }

  private fun getEffectiveAnimatorScale(): Float {
    return try {
      android.provider.Settings.Global.getFloat(
        context?.contentResolver,
        android.provider.Settings.Global.ANIMATOR_DURATION_SCALE,
        1f,
      )
    } catch (_: Throwable) {
      1f
    }
  }

  private val autoAdvanceRunnable = Runnable {
    autoAdvancePosted = false
    beginAutoSlide()
  }

  private val startPrewarmedAutoSlideRunnable = Runnable {
    if (!prewarmPending) return@Runnable
    prewarmPending = false
    val n = childCount
    val w = width.toFloat()
    if (n <= 1 || w <= 0f || isDragging || !autoPlayEnabled || reducedMotionEnabled || !isAttachedToWindow || !isShown) {
      offsetPx = 0f
      applySlideStates(useHardwareLayers = false)
      setHighFrameRateActive(false)
      invalidate()
      scheduleAutoAdvance(intervalMs)
      return@Runnable
    }
    val nextIdx = (currentIndex + 1) % n
    val curChild = getChildAt(currentIndex)
    val nextChild = getChildAt(nextIdx)
    animCurChild = curChild
    animOtherChild = nextChild
    animOtherDir = 1
    startSlideValueAnimator(
      fromPx = 0f,
      toPx = -w,
      deltaIndex = 1,
      durationMs = transitionDurationMs,
      interpolator = HERO_AUTO_INTERP,
      userInitiated = false,
    )
  }

  private fun cancelPendingAutoAdvance() {
    if (autoAdvancePosted) {
      removeCallbacks(autoAdvanceRunnable)
      autoAdvancePosted = false
    }
  }

  private fun cancelPrewarm() {
    if (prewarmPending) {
      removeCallbacks(startPrewarmedAutoSlideRunnable)
      prewarmPending = false
    }
  }

  private fun scheduleAutoAdvance(delayMs: Long = intervalMs) {
    cancelPendingAutoAdvance()
    if (!autoPlayEnabled || reducedMotionEnabled || !isAttachedToWindow || childCount <= 1) {
      return
    }
    autoAdvancePosted = true
    postDelayed(autoAdvanceRunnable, delayMs.coerceAtLeast(250L))
  }

  private fun cancelActiveMotion(snapToRest: Boolean) {
    cancelPrewarm()
    activeAnimator?.let { anim ->
      animatorCancelled = true
      anim.cancel()
    }
    activeAnimator = null
    if (snapToRest) {
      offsetPx = 0f
      animCurChild = null
      animOtherChild = null
      applySlideStates(useHardwareLayers = false)
      setHighFrameRateActive(false)
    }
  }

  private fun beginAutoSlide() {
    val n = childCount
    val w = width.toFloat()
    if (n <= 1 || w <= 0f) return
    if (!autoPlayEnabled || reducedMotionEnabled || isDragging || prewarmPending || activeAnimator?.isRunning == true) {
      return
    }
    if (MainActivity.isTransitionActive) {
      scheduleAutoAdvance(520L)
      return
    }
    if (!isEffectivelyVisibleOnScreen()) {
      scheduleAutoAdvance(2200L)
      return
    }
    val now = SystemClock.uptimeMillis()
    if (now < cooldownUntilMs) {
      scheduleAutoAdvance((cooldownUntilMs - now + 32L).coerceAtLeast(350L))
      return
    }
    updateWindowBottomCache()
    val animScale = getEffectiveAnimatorScale()
    if (animScale <= 0f) {
      currentIndex = (currentIndex + 1) % n
      offsetPx = 0f
      applySlideStates(useHardwareLayers = false)
      invalidate()
      scheduleAutoAdvance(intervalMs)
      return
    }

    val nextIdx = (currentIndex + 1) % n
    val curChild = getChildAt(currentIndex)
    val nextChild = getChildAt(nextIdx)
    animCurChild = curChild
    animOtherChild = nextChild
    animOtherDir = 1
    offsetPx = 0f

    setHighFrameRateActive(true)
    applySlideStates(useHardwareLayers = true, forcedNextIdx = nextIdx)

    prewarmPending = true
    postOnAnimation(startPrewarmedAutoSlideRunnable)
  }

  private fun startSlideValueAnimator(
    fromPx: Float,
    toPx: Float,
    deltaIndex: Int,
    durationMs: Long,
    interpolator: android.view.animation.Interpolator,
    userInitiated: Boolean,
  ) {
    activeAnimator?.let { prev ->
      animatorCancelled = true
      prev.cancel()
    }
    animatorCancelled = false
    setHighFrameRateActive(true)

    val anim = ValueAnimator.ofFloat(fromPx, toPx).apply {
      duration = durationMs.coerceAtLeast(120L)
      this.interpolator = interpolator
      addUpdateListener { va ->
        offsetPx = va.animatedValue as Float
        applyMovingTranslationsOnly()
        invalidate()
      }
      addListener(
        object : AnimatorListenerAdapter() {
          override fun onAnimationCancel(animation: Animator) {
            animatorCancelled = true
          }

          override fun onAnimationEnd(animation: Animator) {
            if (activeAnimator === animation) {
              activeAnimator = null
            }
            if (animatorCancelled) {
              return
            }
            val n = childCount
            if (n > 0) {
              currentIndex = ((currentIndex + deltaIndex) % n + n) % n
            } else {
              currentIndex = 0
            }
            offsetPx = 0f
            applySlideStates(useHardwareLayers = false)
            setHighFrameRateActive(false)
            animCurChild = null
            animOtherChild = null
            invalidate()
            if (userInitiated) {
              cooldownUntilMs = SystemClock.uptimeMillis() + 5500L
            }
            scheduleAutoAdvance(intervalMs)
          }
        },
      )
    }
    activeAnimator = anim
    anim.start()
  }

  private fun applyMovingTranslationsOnly() {
    val w = width.toFloat()
    if (w <= 0f) return
    val cur = animCurChild
    val other = animOtherChild
    cur?.translationX = offsetPx
    if (other != null && other !== cur) {
      other.translationX = if (animOtherDir >= 0) (w + offsetPx) else (-w + offsetPx)
    }
  }

  private fun applySlideStates(useHardwareLayers: Boolean, forcedNextIdx: Int = -1) {
    val n = childCount
    if (n <= 0) return
    if (currentIndex >= n || currentIndex < 0) {
      currentIndex = 0
    }
    val w = width.toFloat()
    val dir = when {
      offsetPx < -0.5f -> 1
      offsetPx > 0.5f -> -1
      forcedNextIdx >= 0 -> 1
      else -> 0
    }
    val partnerIdx = when {
      forcedNextIdx in 0 until n && forcedNextIdx != currentIndex -> forcedNextIdx
      dir > 0 -> (currentIndex + 1) % n
      dir < 0 -> (currentIndex - 1 + n) % n
      else -> -1
    }

    animCurChild = getChildAt(currentIndex)
    animOtherChild = if (partnerIdx >= 0) getChildAt(partnerIdx) else null
    animOtherDir = if (dir != 0) dir else 1

    for (i in 0 until n) {
      val child = getChildAt(i) ?: continue
      val isCur = i == currentIndex
      val isPartner = i == partnerIdx
      val visible = isCur || isPartner
      if (visible) {
        if (child.visibility != View.VISIBLE) {
          child.visibility = View.VISIBLE
        }
        val tx = when {
          isCur -> offsetPx
          dir >= 0 -> w + offsetPx
          else -> -w + offsetPx
        }
        child.translationX = tx
        child.translationZ = if (isCur) 1f else 0.5f
        setHardwareLayerEnabled(child, useHardwareLayers)
        if (child is ReactViewGroup) {
          val desiredPe = if (isCur && !useHardwareLayers && abs(offsetPx) < 0.5f) {
            PointerEvents.AUTO
          } else {
            PointerEvents.NONE
          }
          if (child.pointerEvents != desiredPe) {
            child.pointerEvents = desiredPe
          }
        }
        child.importantForAccessibility = if (isCur && abs(offsetPx) < 0.5f) {
          View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        } else {
          View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
      } else {
        if (child.visibility != View.INVISIBLE) {
          child.visibility = View.INVISIBLE
        }
        child.translationX = 0f
        child.translationZ = 0f
        setHardwareLayerEnabled(child, false)
        if (child is ReactViewGroup && child.pointerEvents != PointerEvents.NONE) {
          child.pointerEvents = PointerEvents.NONE
        }
        child.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      }
    }
  }

  override fun onViewAdded(child: View) {
    super.onViewAdded(child)
    if (indexOfChild(child) != currentIndex) {
      child.visibility = View.INVISIBLE
      child.translationZ = 0f
      if (child is ReactViewGroup) {
        child.pointerEvents = PointerEvents.NONE
      }
      child.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }
    applySlideStates(useHardwareLayers = isDragging || prewarmPending || activeAnimator?.isRunning == true)
    invalidate()
    scheduleAutoAdvance(intervalMs)
  }

  override fun onViewRemoved(child: View) {
    super.onViewRemoved(child)
    if (animCurChild === child) animCurChild = null
    if (animOtherChild === child) animOtherChild = null
    if (childCount <= 1) {
      cancelActiveMotion(snapToRest = true)
      cancelPendingAutoAdvance()
    } else if (currentIndex >= childCount) {
      currentIndex = 0
      offsetPx = 0f
    }
    applySlideStates(useHardwareLayers = isDragging || prewarmPending || activeAnimator?.isRunning == true)
    invalidate()
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    updateWindowBottomCache()
    applySlideStates(useHardwareLayers = isDragging || prewarmPending || activeAnimator?.isRunning == true)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    if (w != oldw) {
      cancelActiveMotion(snapToRest = true)
      offsetPx = 0f
      applySlideStates(useHardwareLayers = false)
    }
    updateWindowBottomCache()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    updateWindowBottomCache()
    applySlideStates(useHardwareLayers = false)
    scheduleAutoAdvance(intervalMs)
  }

  override fun onDetachedFromWindow() {
    cancelPendingAutoAdvance()
    cancelActiveMotion(snapToRest = false)
    for (i in 0 until childCount) {
      setHardwareLayerEnabled(getChildAt(i), false)
    }
    setHighFrameRateActive(false)
    recycleVelocityTracker()
    cachedWindowBottom = Int.MAX_VALUE
    super.onDetachedFromWindow()
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (!hasWindowFocus) {
      cancelPendingAutoAdvance()
      if (!isDragging && (prewarmPending || activeAnimator?.isRunning == true)) {
        cancelActiveMotion(snapToRest = true)
      }
    } else if (autoPlayEnabled && !reducedMotionEnabled && childCount > 1) {
      scheduleAutoAdvance(intervalMs)
    }
  }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    if (!isVisible) {
      cancelPendingAutoAdvance()
      if (!isDragging && (prewarmPending || activeAnimator?.isRunning == true)) {
        cancelActiveMotion(snapToRest = true)
      }
    } else if (autoPlayEnabled && !reducedMotionEnabled && childCount > 1) {
      scheduleAutoAdvance(intervalMs)
    }
  }

  private fun ensureVelocityTracker(): VelocityTracker {
    val existing = velocityTracker
    if (existing != null) return existing
    return VelocityTracker.obtain().also { velocityTracker = it }
  }

  private fun recycleVelocityTracker() {
    velocityTracker?.recycle()
    velocityTracker = null
  }

  override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
    if (childCount <= 1 || width <= 0) return false
    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        cancelPendingAutoAdvance()
        activePointerId = ev.getPointerId(0)
        downX = ev.x
        downY = ev.y
        lastX = ev.x
        gestureDecided = false
        isDragging = false
        recycleVelocityTracker()
        ensureVelocityTracker().addMovement(ev)
        return false
      }
      MotionEvent.ACTION_MOVE -> {
        if (gestureDecided) return isDragging
        val pIdx = ev.findPointerIndex(activePointerId)
        if (pIdx < 0) return false
        val x = ev.getX(pIdx)
        val y = ev.getY(pIdx)
        val dx = x - downX
        val dy = y - downY
        val absDx = abs(dx)
        val absDy = abs(dy)
        if (absDx > touchSlop * 0.85f && absDx > absDy * 1.15f) {
          gestureDecided = true
          isDragging = true
          cancelPrewarm()
          activeAnimator?.let { anim ->
            animatorCancelled = true
            anim.cancel()
          }
          activeAnimator = null
          lastX = x
          ensureVelocityTracker().addMovement(ev)
          updateWindowBottomCache()
          setHighFrameRateActive(true)
          applySlideStates(useHardwareLayers = true)
          parent?.requestDisallowInterceptTouchEvent(true)
          return true
        } else if (absDy > touchSlop) {
          gestureDecided = true
          isDragging = false
          recycleVelocityTracker()
          scheduleAutoAdvance(intervalMs)
          return false
        }
        return false
      }
      MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_UP -> {
        gestureDecided = false
        isDragging = false
        activePointerId = MotionEvent.INVALID_POINTER_ID
        recycleVelocityTracker()
        if (activeAnimator?.isRunning != true && !prewarmPending) {
          scheduleAutoAdvance(intervalMs)
        }
        return false
      }
    }
    return false
  }

  override fun onTouchEvent(ev: MotionEvent): Boolean {
    if (childCount <= 1 || width <= 0) return super.onTouchEvent(ev)
    val vt = ensureVelocityTracker()
    vt.addMovement(ev)
    val w = width.toFloat()

    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        cancelPendingAutoAdvance()
        activePointerId = ev.getPointerId(0)
        downX = ev.x
        downY = ev.y
        lastX = ev.x
        return true
      }
      MotionEvent.ACTION_MOVE -> {
        val pIdx = ev.findPointerIndex(activePointerId)
        if (pIdx < 0) return isDragging
        val x = ev.getX(pIdx)
        if (!isDragging) {
          val dx = x - downX
          val dy = ev.getY(pIdx) - downY
          if (abs(dx) > touchSlop * 0.85f && abs(dx) > abs(dy) * 1.15f) {
            gestureDecided = true
            isDragging = true
            cancelPrewarm()
            activeAnimator?.let { anim ->
              animatorCancelled = true
              anim.cancel()
            }
            activeAnimator = null
            lastX = x
            updateWindowBottomCache()
            setHighFrameRateActive(true)
            parent?.requestDisallowInterceptTouchEvent(true)
          } else {
            return true
          }
        }
        val moveDx = x - lastX
        lastX = x
        offsetPx = (offsetPx + moveDx).coerceIn(-w * 0.998f, w * 0.998f)
        applySlideStates(useHardwareLayers = true)
        invalidate()
        return true
      }
      MotionEvent.ACTION_POINTER_DOWN -> {
        val idx = ev.actionIndex
        activePointerId = ev.getPointerId(idx)
        lastX = ev.getX(idx)
        return true
      }
      MotionEvent.ACTION_POINTER_UP -> {
        val idx = ev.actionIndex
        if (ev.getPointerId(idx) == activePointerId) {
          val newIdx = if (idx == 0) 1 else 0
          if (newIdx < ev.pointerCount) {
            activePointerId = ev.getPointerId(newIdx)
            lastX = ev.getX(newIdx)
          }
        }
        return true
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        val wasDragging = isDragging
        isDragging = false
        gestureDecided = false
        parent?.requestDisallowInterceptTouchEvent(false)

        vt.computeCurrentVelocity(1000)
        val vx = if (activePointerId != MotionEvent.INVALID_POINTER_ID) {
          vt.getXVelocity(activePointerId)
        } else {
          0f
        }
        activePointerId = MotionEvent.INVALID_POINTER_ID
        recycleVelocityTracker()

        if (!wasDragging) {
          if (activeAnimator?.isRunning != true && !prewarmPending) {
            applySlideStates(useHardwareLayers = false)
            setHighFrameRateActive(false)
          }
          scheduleAutoAdvance(intervalMs)
          return false
        }

        val minFlingVel = 360f * density
        val delta = if (ev.actionMasked == MotionEvent.ACTION_CANCEL) {
          when {
            offsetPx <= -w * 0.5f -> 1
            offsetPx >= w * 0.5f -> -1
            else -> 0
          }
        } else {
          when {
            offsetPx < -w * 0.18f || (vx < -minFlingVel && offsetPx < -4f) -> 1
            offsetPx > w * 0.18f || (vx > minFlingVel && offsetPx > 4f) -> -1
            else -> 0
          }
        }

        if (delta != 0) {
          try {
            performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
          } catch (_: Throwable) {}
        }

        val targetPx = -delta * w
        val remainRatio = (abs(targetPx - offsetPx) / w).coerceIn(0.15f, 1f)
        val settleMs = (remainRatio * 290f).toLong().coerceIn(150L, 300L)
        val n = childCount
        val partnerIdx = when {
          delta > 0 -> (currentIndex + 1) % n
          delta < 0 -> (currentIndex - 1 + n) % n
          offsetPx < -0.5f -> (currentIndex + 1) % n
          offsetPx > 0.5f -> (currentIndex - 1 + n) % n
          else -> -1
        }
        animCurChild = getChildAt(currentIndex)
        animOtherChild = if (partnerIdx >= 0) getChildAt(partnerIdx) else null
        animOtherDir = when {
          delta != 0 -> delta
          offsetPx > 0.5f -> -1
          else -> 1
        }
        if (partnerIdx >= 0) {
          applySlideStates(useHardwareLayers = true, forcedNextIdx = partnerIdx)
        }
        startSlideValueAnimator(
          fromPx = offsetPx,
          toPx = targetPx,
          deltaIndex = delta,
          durationMs = settleMs,
          interpolator = HERO_SETTLE_INTERP,
          userInitiated = true,
        )
        return true
      }
    }
    return super.onTouchEvent(ev)
  }

  override fun dispatchDraw(canvas: Canvas) {
    super.dispatchDraw(canvas)
    val n = childCount
    if (!showDotsEnabled || n <= 1 || width <= 0 || height <= 0) return

    val slotW = 11f * density
    val gap = 2f * density
    val padH = 9f * density
    val padV = 4.5f * density
    val dotW = 5f * density
    val pillH = 4.5f * density
    val strokeW = 1f * density
    val step = slotW + gap

    val innerW = n * slotW + (n - 1) * gap
    val wrapW = padH * 2f + innerW
    val wrapH = padV * 2f + pillH

    val wrapLeft = (width.toFloat() - wrapW) * 0.5f
    val wrapBottom = height.toFloat() - 8f * density
    val wrapTop = wrapBottom - wrapH
    val wrapRight = wrapLeft + wrapW
    val corner = wrapH * 0.5f

    capsuleRect.set(wrapLeft, wrapTop, wrapRight, wrapBottom)
    bgPaint.color = if (isDarkMode) 0x850A0B14.toInt() else 0xC7FFFFFF.toInt()
    canvas.drawRoundRect(capsuleRect, corner, corner, bgPaint)

    borderPaint.strokeWidth = strokeW
    borderPaint.color = if (isDarkMode) 0x1FFFFFFF else 0x1A0F172A
    capsuleRect.inset(strokeW * 0.5f, strokeW * 0.5f)
    canvas.drawRoundRect(capsuleRect, corner, corner, borderPaint)

    dotPaint.color = if (isDarkMode) 0x6BFFFFFF else 0x42111218
    val dotTop = wrapTop + padV
    val dotBottom = dotTop + pillH
    val dotRadius = pillH * 0.5f
    val dotCenterOffset = (slotW - dotW) * 0.5f

    for (i in 0 until n) {
      val dl = wrapLeft + padH + i * step + dotCenterOffset
      dotRect.set(dl, dotTop, dl + dotW, dotBottom)
      canvas.drawRoundRect(dotRect, dotRadius, dotRadius, dotPaint)
    }

    val w = width.toFloat().coerceAtLeast(1f)
    val rawPos = currentIndex.toFloat() + (-offsetPx / w)
    val normPos = when {
      rawPos > (n - 1) -> {
        val over = (rawPos - (n - 1)).coerceIn(0f, 1f)
        (n - 1) * (1f - over)
      }
      rawPos < 0f -> {
        val under = (-rawPos).coerceIn(0f, 1f)
        (n - 1) * under
      }
      else -> rawPos
    }

    val pillLeft = wrapLeft + padH + normPos * step
    pillRect.set(pillLeft, dotTop, pillLeft + slotW, dotBottom)
    pillPaint.color = accentColorInt
    canvas.drawRoundRect(pillRect, dotRadius, dotRadius, pillPaint)
  }

  companion object {
    private val HERO_AUTO_INTERP = PathInterpolator(0.22f, 1.0f, 0.36f, 1.0f)
    private val HERO_SETTLE_INTERP = PathInterpolator(0.20f, 0.90f, 0.28f, 1.0f)

    internal fun isTargetAboveBlur(target: View?, minBlurTopY: Int): Boolean {
      if (target == null || minBlurTopY == Int.MAX_VALUE) return false
      var cur: View? = target
      var depth = 0
      while (cur != null && depth < 12) {
        if (cur is AniPlayHeroPagerView) {
          val bottomY = cur.cachedWindowBottom
          return bottomY in 1 until (minBlurTopY - 4)
        }
        cur = cur.parent as? View
        depth++
      }
      return false
    }
  }
}

@ReactModule(name = AniPlayHeroPagerViewManager.REACT_CLASS)
class AniPlayHeroPagerViewManager : ReactViewManager() {
  override fun getName(): String = REACT_CLASS

  override fun createViewInstance(context: ThemedReactContext): ReactViewGroup =
    AniPlayHeroPagerView(context)

  @ReactProp(name = "autoPlay", defaultBoolean = true)
  fun setAutoPlay(view: ReactViewGroup, autoPlay: Boolean) {
    (view as? AniPlayHeroPagerView)?.autoPlayEnabled = autoPlay
  }

  @ReactProp(name = "intervalMs", defaultInt = 6500)
  fun setIntervalMs(view: ReactViewGroup, intervalMs: Int) {
    (view as? AniPlayHeroPagerView)?.intervalMs = intervalMs.toLong()
  }

  @ReactProp(name = "transitionDurationMs", defaultInt = 440)
  fun setTransitionDurationMs(view: ReactViewGroup, durationMs: Int) {
    (view as? AniPlayHeroPagerView)?.transitionDurationMs = durationMs.toLong()
  }

  @ReactProp(name = "reducedMotion", defaultBoolean = false)
  fun setReducedMotion(view: ReactViewGroup, reduced: Boolean) {
    (view as? AniPlayHeroPagerView)?.reducedMotionEnabled = reduced
  }

  @ReactProp(name = "resetToken", defaultInt = 0)
  fun setResetToken(view: ReactViewGroup, token: Int) {
    (view as? AniPlayHeroPagerView)?.setResetToken(token)
  }

  @ReactProp(name = "isDark", defaultBoolean = true)
  fun setIsDark(view: ReactViewGroup, isDark: Boolean) {
    (view as? AniPlayHeroPagerView)?.isDarkMode = isDark
  }

  @ReactProp(name = "accentColor", customType = "Color")
  fun setAccentColor(view: ReactViewGroup, color: Int?) {
    if (color != null) {
      (view as? AniPlayHeroPagerView)?.accentColorInt = color
    }
  }

  @ReactProp(name = "accentColorHex")
  fun setAccentColorHex(view: ReactViewGroup, hex: String?) {
    if (hex.isNullOrBlank()) return
    try {
      (view as? AniPlayHeroPagerView)?.accentColorInt = Color.parseColor(hex.trim())
    } catch (_: Throwable) {}
  }

  @ReactProp(name = "showDots", defaultBoolean = true)
  fun setShowDots(view: ReactViewGroup, showDots: Boolean) {
    (view as? AniPlayHeroPagerView)?.showDotsEnabled = showDots
  }

  companion object {
    const val REACT_CLASS = "AniPlayHeroPagerView"
  }
}
