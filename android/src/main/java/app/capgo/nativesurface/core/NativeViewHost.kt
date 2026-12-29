package app.capgo.nativesurface.core

import android.content.Context
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.util.concurrent.ConcurrentHashMap

/**
 * Mode B: True Android Native View Host (for AdMob, MapView, DRM video).
 * Zero Rust binaries, zero disk PNGs.
 */
class NativeViewHost {
    private data class MountedEntry(
        val surfaceId: String,
        val container: FrameLayout,
        val contentView: View,
        val provider: NativeViewProvider
    )

    private val mounted = ConcurrentHashMap<String, MountedEntry>()

    fun mount(
        surfaceId: String,
        viewType: String,
        webView: WebView,
        xPx: Int,
        yPx: Int,
        wPx: Int,
        hPx: Int,
        placement: String,
        options: Map<String, String>
    ): String {
        unmount(surfaceId)
        val provider = NativeSurfaceRegistry.viewProvider(viewType)
            ?: throw IllegalArgumentException("No NativeViewProvider registered for '$viewType'")

        val contentView = provider.createView(webView.context, surfaceId, options)
        val container = FrameLayout(webView.context).apply {
            clipChildren = true
            clipToPadding = true
            addView(contentView, FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            ))
        }

        val parent = webView.parent as? ViewGroup
            ?: throw IllegalStateException("WebView has no ViewGroup parent")

        val lp = FrameLayout.LayoutParams(wPx, hPx).apply {
            leftMargin = xPx
            topMargin = yPx
        }

        val resolved = if (placement == "underlay") {
            webView.setBackgroundColor(Color.TRANSPARENT)
            val idx = parent.indexOfChild(webView).coerceAtLeast(0)
            parent.addView(container, idx, lp)
            "underlay"
        } else {
            parent.addView(container, lp)
            "overlay"
        }

        mounted[surfaceId] = MountedEntry(surfaceId, container, contentView, provider)
        return resolved
    }

    fun update(surfaceId: String, xPx: Int, yPx: Int, wPx: Int, hPx: Int, clip: Rect?, visible: Boolean) {
        val entry = mounted[surfaceId] ?: return
        entry.container.visibility = if (visible) View.VISIBLE else View.GONE
        val lp = entry.container.layoutParams as? ViewGroup.MarginLayoutParams
        if (lp != null) {
            lp.width = wPx
            lp.height = hPx
            lp.leftMargin = xPx
            lp.topMargin = yPx
            entry.container.layoutParams = lp
        }
        entry.container.clipBounds = clip
    }

    fun unmount(surfaceId: String) {
        val entry = mounted.remove(surfaceId) ?: return
        entry.provider.destroyView(surfaceId, entry.contentView)
        (entry.container.parent as? ViewGroup)?.removeView(entry.container)
    }

    fun unmountAll() {
        for (id in mounted.keys.toList()) unmount(id)
    }
}

class DemoNativeGlassViewProvider(
    private val onTap: (surfaceId: String, count: Int) -> Unit
) : NativeViewProvider {
    override val viewType: String = "demo-native-glass"
    private val tapCounts = ConcurrentHashMap<String, Int>()

    override fun createView(context: Context, surfaceId: String, options: Map<String, String>): View {
        val layout = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(24, 24, 24, 24)
            background = GradientDrawable().apply {
                setColor(Color.argb(200, 22, 28, 46))
                cornerRadius = 40f
                setStroke(2, Color.argb(90, 255, 255, 255))
            }
        }
        val title = TextView(context).apply {
            text = options["title"] ?: "Real Native Android View"
            setTextColor(Color.WHITE)
            textSize = 15f
            gravity = Gravity.CENTER
        }
        val btn = Button(context).apply {
            text = "Native Button Tap (0)"
            setOnClickListener {
                val next = (tapCounts[surfaceId] ?: 0) + 1
                tapCounts[surfaceId] = next
                text = "Native Button Tap ($next)"
                onTap(surfaceId, next)
            }
        }
        layout.addView(title)
        layout.addView(btn)
        return layout
    }
}
