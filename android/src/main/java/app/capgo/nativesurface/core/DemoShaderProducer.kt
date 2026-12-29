package app.capgo.nativesurface.core

import android.graphics.Color
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.Shader
import android.os.Build
import android.os.SystemClock
import android.view.Surface
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/**
 * Built-in Android hardware-accelerated Surface producer (`demo-metal`) matching the iOS Metal demo.
 * Renders directly onto the MediaCodec hardware input Surface (supporting stacked-alpha transparency
 * and interactive touch ripples).
 */
class DemoShaderProducer : NativeSurfaceProducer {
    override val producerType: String = "demo-metal"

    internal var pacer: FramePacer? = null
    internal var onRecovery: (() -> Unit)? = null
    private val running = AtomicBoolean(false)
    private var renderThread: Thread? = null

    @Volatile private var touchX = 0.5f
    @Volatile private var touchY = 0.5f
    @Volatile private var touchActive = false
    @Volatile private var rippleX = 0.5f
    @Volatile private var rippleY = 0.5f
    @Volatile private var rippleStartMs = -10_000L
    @Volatile private var pinchScale = 1.0f

    override fun start(config: NativeSurfaceConfig, inputSurface: Surface, onFrameSubmitted: () -> Unit) {
        stop()
        running.set(true)
        val startMs = SystemClock.elapsedRealtime()
        val frameIntervalNs = (1_000_000_000L / config.fps.coerceIn(1, 120))

        renderThread = Thread({
            val orbPaint = Paint(Paint.ANTI_ALIAS_FLAG)
            val haloPaint = Paint(Paint.ANTI_ALIAS_FLAG)
            val alphaPaint = Paint(Paint.ANTI_ALIAS_FLAG)
            val gridPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.argb(40, 120, 180, 255)
                strokeWidth = 2f
            }

            var deadline = System.nanoTime()
            while (running.get() && inputSurface.isValid) {
                val remaining = deadline - System.nanoTime()
                if (remaining > 0) {
                    try {
                        Thread.sleep(remaining / 1_000_000L, (remaining % 1_000_000L).toInt())
                    } catch (_: InterruptedException) { break }
                }
                if (!running.get()) break
                val frameStart = System.nanoTime()
                deadline += frameIntervalNs
                if (deadline <= frameStart) deadline = frameStart + frameIntervalNs
                when (pacer?.reserve(frameStart)) {
                    FramePacer.Action.WAIT -> continue
                    FramePacer.Action.RECOVER -> onRecovery?.invoke()
                    else -> Unit
                }
                val canvas = try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        inputSurface.lockHardwareCanvas()
                    } else {
                        inputSurface.lockCanvas(null)
                    }
                } catch (_: Throwable) {
                    break
                }

                try {
                    val t = (SystemClock.elapsedRealtime() - startMs) / 1000f
                    val w = config.alignedWidth.toFloat()
                    val h = config.alignedHeight.toFloat()

                    val cx = if (touchActive) touchX * w else (0.5f + sin(t * 0.9f) * 0.18f) * w
                    val cy = if (touchActive) touchY * h else (0.5f + cos(t * 0.7f) * 0.12f) * h
                    val radius = min(w, h) * 0.28f * pinchScale * (1f + 0.04f * sin(t * 3.1f))

                    if (!config.stackedAlpha) {
                        canvas.drawColor(Color.rgb(12, 16, 28))
                        val step = w / 10f
                        var gx = 0f
                        while (gx < w) {
                            canvas.drawLine(gx, 0f, gx, h, gridPaint)
                            gx += step
                        }
                        var gy = 0f
                        while (gy < h) {
                            canvas.drawLine(0f, gy, w, gy, gridPaint)
                            gy += step
                        }
                    } else {
                        canvas.drawColor(Color.BLACK)
                    }

                    // Iridescent metallic orb (RGB half)
                    val hue1 = (t * 45f) % 360f
                    val hue2 = (hue1 + 120f) % 360f
                    val c1 = Color.HSVToColor(floatArrayOf(hue1, 0.75f, 1.0f))
                    val c2 = Color.HSVToColor(floatArrayOf(hue2, 0.85f, 0.85f))

                    haloPaint.shader = RadialGradient(
                        cx, cy, radius * 1.65f,
                        intArrayOf(c1, c2, Color.TRANSPARENT),
                        floatArrayOf(0f, 0.55f, 1f),
                        Shader.TileMode.CLAMP
                    )
                    canvas.drawCircle(cx, cy, radius * 1.65f, haloPaint)

                    orbPaint.shader = RadialGradient(
                        cx - radius * 0.32f, cy - radius * 0.32f, radius * 1.2f,
                        intArrayOf(Color.WHITE, c1, c2, Color.rgb(18, 22, 38)),
                        floatArrayOf(0f, 0.28f, 0.72f, 1f),
                        Shader.TileMode.CLAMP
                    )
                    canvas.drawCircle(cx, cy, radius, orbPaint)

                    val dtRipple = (SystemClock.elapsedRealtime() - rippleStartMs) / 1000f
                    if (dtRipple in 0f..1.8f) {
                        val rr = dtRipple * min(w, h) * 0.6f
                        val rAlpha = ((1f - dtRipple / 1.8f) * 255f).toInt().coerceIn(0, 255)
                        val rp = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                            style = Paint.Style.STROKE
                            strokeWidth = 6f
                            color = Color.argb(rAlpha, 120, 235, 255)
                        }
                        canvas.drawCircle(rippleX * w, rippleY * h, rr, rp)
                    }

                    // Stacked alpha half (y: h..2h)
                    if (config.stackedAlpha) {
                        canvas.save()
                        canvas.translate(0f, h)
                        alphaPaint.shader = RadialGradient(
                            cx, cy, radius * 1.55f,
                            intArrayOf(Color.WHITE, Color.WHITE, Color.rgb(140, 140, 140), Color.BLACK),
                            floatArrayOf(0f, 0.62f, 0.72f, 1f),
                            Shader.TileMode.CLAMP
                        )
                        canvas.drawCircle(cx, cy, radius * 1.55f, alphaPaint)
                        if (dtRipple in 0f..1.8f) {
                            val rr = dtRipple * min(w, h) * 0.6f
                            val rVal = ((1f - dtRipple / 1.8f) * 230f).toInt().coerceIn(0, 255)
                            val rp = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                                style = Paint.Style.STROKE
                                strokeWidth = 10f
                                color = Color.rgb(rVal, rVal, rVal)
                            }
                            canvas.drawCircle(rippleX * w, rippleY * h, rr, rp)
                        }
                        canvas.restore()
                    }
                } finally {
                    try {
                        inputSurface.unlockCanvasAndPost(canvas)
                        onFrameSubmitted()
                    } catch (_: Throwable) {
                    }
                }

            }
        }, "CapgoNativeSurface-DemoShader").apply {
            isDaemon = true
            start()
        }
    }

    override fun stop() {
        running.set(false)
        try {
            renderThread?.interrupt()
            renderThread?.join(400)
        } catch (_: Throwable) {
        }
        renderThread = null
    }

    override fun handleInput(event: SurfaceInputEvent) {
        when (event.type) {
            SurfaceWire.INPUT_POINTER_DOWN -> {
                touchX = event.x
                touchY = event.y
                touchActive = true
                rippleX = event.x
                rippleY = event.y
                rippleStartMs = SystemClock.elapsedRealtime()
            }
            SurfaceWire.INPUT_POINTER_MOVE -> {
                touchX = event.x
                touchY = event.y
                touchActive = true
            }
            SurfaceWire.INPUT_POINTER_UP, SurfaceWire.INPUT_POINTER_CANCEL -> {
                touchActive = false
            }
            SurfaceWire.INPUT_PINCH -> {
                pinchScale = event.param1.coerceIn(0.4f, 2.2f)
            }
        }
    }
}
