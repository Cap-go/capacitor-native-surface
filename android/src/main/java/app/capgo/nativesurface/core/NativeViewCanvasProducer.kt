package app.capgo.nativesurface.core

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.MotionEvent
import android.view.Surface
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Reusable Mode A base producer that renders any Android View (Android UI, Jetpack Compose,
 * popups, cards, charts, PDF views, etc.) offscreen into the hardware MediaCodec Surface
 * with optional stacked RGB+Alpha transparency and forwards DOM `<canvas>` pointer events
 * as real Android `MotionEvent`s.
 */
open class AndroidViewSurfaceProducer @JvmOverloads constructor(
    override val producerType: String = "native-view-canvas",
    private val contextProvider: () -> Context? = { NativeSurfaceManager.getApplicationContext() }
) : NativeSurfaceProducer {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val running = AtomicBoolean(false)
    private val dirty = AtomicBoolean(true)

    private var config: NativeSurfaceConfig? = null
    private var inputSurface: Surface? = null
    private var onFrameSubmitted: (() -> Unit)? = null
    private var hostedView: View? = null
    private var renderBitmap: Bitmap? = null
    private var renderCanvas: Canvas? = null
    private var alphaBitmap: Bitmap? = null
    private var downTimeMs: Long = 0L
    private var lastPushMs: Long = 0L

    private val alphaPaint = Paint().apply {
        // Maps pixel alpha (A) to grayscale RGB (R=A, G=A, B=A, A=255) for stacked-alpha H.264.
        colorFilter = ColorMatrixColorFilter(
            ColorMatrix(
                floatArrayOf(
                    0f, 0f, 0f, 1f, 0f,
                    0f, 0f, 0f, 1f, 0f,
                    0f, 0f, 0f, 1f, 0f,
                    0f, 0f, 0f, 0f, 255f
                )
            )
        )
    }

    protected open fun makeView(context: Context, config: NativeSurfaceConfig): View? {
        val viewType = config.options["viewType"] ?: return null
        val provider = NativeSurfaceRegistry.viewProvider(viewType) ?: return null
        return provider.createView(context, config.surfaceId, config.options)
    }

    protected open fun destroyView(view: View, config: NativeSurfaceConfig) {
        val viewType = config.options["viewType"] ?: return
        NativeSurfaceRegistry.viewProvider(viewType)?.destroyView(config.surfaceId, view)
    }

    fun setNeedsRender() {
        dirty.set(true)
    }

    override fun start(config: NativeSurfaceConfig, inputSurface: Surface, onFrameSubmitted: () -> Unit) {
        this.config = config
        this.inputSurface = inputSurface
        this.onFrameSubmitted = onFrameSubmitted
        running.set(true)
        dirty.set(true)

        mainHandler.post {
            if (!running.get()) return@post
            val ctx = contextProvider() ?: return@post
            val view = makeView(ctx, config) ?: return@post
            layoutView(view, config.alignedWidth, config.alignedHeight)
            hostedView = view
            scheduleTick()
        }
    }

    override fun stop() {
        running.set(false)
        mainHandler.removeCallbacksAndMessages(null)
        mainHandler.post {
            val view = hostedView
            val cfg = config
            if (view != null && cfg != null) {
                destroyView(view, cfg)
            }
            hostedView = null
            renderBitmap?.recycle()
            renderBitmap = null
            renderCanvas = null
            alphaBitmap?.recycle()
            alphaBitmap = null
            inputSurface = null
            onFrameSubmitted = null
        }
    }

    override fun handleInput(event: SurfaceInputEvent) {
        mainHandler.post {
            val view = hostedView ?: return@post
            val cfg = config ?: return@post
            val px = event.x * cfg.alignedWidth
            val py = event.y * cfg.alignedHeight
            val now = SystemClock.uptimeMillis()

            val action = when (event.type) {
                SurfaceWire.INPUT_POINTER_DOWN -> {
                    downTimeMs = now
                    MotionEvent.ACTION_DOWN
                }
                SurfaceWire.INPUT_POINTER_MOVE -> MotionEvent.ACTION_MOVE
                SurfaceWire.INPUT_POINTER_UP -> MotionEvent.ACTION_UP
                SurfaceWire.INPUT_POINTER_CANCEL -> MotionEvent.ACTION_CANCEL
                else -> return@post
            }

            val motion = MotionEvent.obtain(downTimeMs, now, action, px, py, 0)
            try {
                view.dispatchTouchEvent(motion)
                dirty.set(true)
                renderFrameIfNeeded(force = true)
            } finally {
                motion.recycle()
            }
        }
    }

    override fun handleCommand(command: String, payload: Map<String, String>): Map<String, Any>? {
        if (command == "redraw" || command == "refresh") {
            setNeedsRender()
            return mapOf("ok" to true)
        }
        return null
    }

    private fun layoutView(view: View, width: Int, height: Int) {
        val wSpec = View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY)
        val hSpec = View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY)
        view.measure(wSpec, hSpec)
        view.layout(0, 0, width, height)
    }

    private fun scheduleTick() {
        if (!running.get()) return
        val cfg = config ?: return
        val intervalMs = (1000L / cfg.fps.coerceIn(1, 60)).coerceAtLeast(16L)
        renderFrameIfNeeded(force = false)
        mainHandler.postDelayed({ scheduleTick() }, intervalMs)
    }

    private fun renderFrameIfNeeded(force: Boolean) {
        if (!running.get()) return
        val cfg = config ?: return
        val view = hostedView ?: return
        val surface = inputSurface ?: return
        if (!surface.isValid) return

        val now = SystemClock.elapsedRealtime()
        val continuous = cfg.options["continuous"] == "1" || cfg.options["continuous"] == "true"
        val heartbeat = now - lastPushMs >= 800L
        if (!force && !dirty.getAndSet(false) && !continuous && !heartbeat) {
            return
        }

        val w = cfg.alignedWidth
        val h = cfg.alignedHeight

        if (renderBitmap == null || renderBitmap?.width != w || renderBitmap?.height != h) {
            renderBitmap?.recycle()
            renderBitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            renderCanvas = Canvas(renderBitmap!!)
        }

        val bmp = renderBitmap ?: return
        val bmpCanvas = renderCanvas ?: return
        bmpCanvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
        layoutView(view, w, h)
        view.draw(bmpCanvas)

        val surfaceCanvas = try {
            surface.lockHardwareCanvas()
        } catch (_: Throwable) {
            try {
                surface.lockCanvas(null)
            } catch (_: Throwable) {
                null
            }
        } ?: return

        try {
            surfaceCanvas.drawColor(Color.BLACK)
            surfaceCanvas.drawBitmap(bmp, 0f, 0f, null)
            if (cfg.stackedAlpha) {
                val src = Rect(0, 0, w, h)
                val dst = Rect(0, h, w, h * 2)
                surfaceCanvas.drawBitmap(bmp, src, dst, alphaPaint)
            }
        } finally {
            try {
                surface.unlockCanvasAndPost(surfaceCanvas)
                lastPushMs = now
                onFrameSubmitted?.invoke()
            } catch (_: Throwable) {
                // Surface released during teardown
            }
        }
    }
}

/**
 * Built-in native popup card view provider (`demo-native-popup`) usable in both Mode A
 * (`native-view-canvas`) and Mode B (`mountNativeView`).
 */
class DemoNativePopupViewProvider(
    private val onAction: (surfaceId: String, action: String, count: Int) -> Unit
) : NativeViewProvider {
    override val viewType: String = "demo-native-popup"
    private val counts = ConcurrentHashMap<String, Int>()

    override fun createView(context: Context, surfaceId: String, options: Map<String, String>): View {
        val root = FrameLayout(context).apply {
            setBackgroundColor(Color.TRANSPARENT)
            setPadding(24, 24, 24, 24)
        }

        val card = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(36, 36, 36, 36)
            background = GradientDrawable().apply {
                setColor(Color.argb(240, 23, 33, 56))
                cornerRadius = 44f
                setStroke(3, Color.argb(140, 56, 189, 248))
            }
        }

        val badge = TextView(context).apply {
            text = options["badge"] ?: "NATIVE POPUP IN CANVAS"
            setTextColor(Color.rgb(125, 227, 255))
            textSize = 11f
            gravity = Gravity.CENTER
        }

        val title = TextView(context).apply {
            text = options["title"] ?: "Native Android Popup Card"
            setTextColor(Color.WHITE)
            textSize = 18f
            gravity = Gravity.CENTER
            setPadding(0, 12, 0, 8)
        }

        val message = TextView(context).apply {
            text = options["message"] ?: "Rendered offscreen by Android Views with stacked alpha transparency and touch forwarding."
            setTextColor(Color.argb(204, 255, 255, 255))
            textSize = 13f
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, 20)
        }

        val button = Button(context).apply {
            text = options["cta"] ?: "Confirm Action (0)"
            setTextColor(Color.WHITE)
            background = GradientDrawable().apply {
                setColor(Color.rgb(32, 167, 255))
                cornerRadius = 24f
            }
            setOnClickListener {
                val next = (counts[surfaceId] ?: 0) + 1
                counts[surfaceId] = next
                text = "Confirmed ($next)"
                onAction(surfaceId, "confirm", next)
            }
        }

        card.addView(badge)
        card.addView(title)
        card.addView(message)
        card.addView(button)

        root.addView(
            card,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
        )
        return root
    }

    override fun destroyView(surfaceId: String, view: View) {
        counts.remove(surfaceId)
    }
}
