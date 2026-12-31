package app.capgo.nativesurface.plugin

import android.graphics.Rect
import app.capgo.nativesurface.core.DemoNativeGlassViewProvider
import app.capgo.nativesurface.core.DemoNativePopupViewProvider
import app.capgo.nativesurface.core.NativeSurfaceConfig
import app.capgo.nativesurface.core.NativeSurfaceManager
import app.capgo.nativesurface.core.NativeSurfaceRegistry
import app.capgo.nativesurface.core.NativeViewHost
import com.getcapacitor.Bridge
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlin.math.roundToInt

@CapacitorPlugin(name = "NativeSurface")
class CapacitorNativeSurfacePlugin : Plugin() {
    private val pluginVersion = "9.0.1"
    private val nativeViewHost = NativeViewHost()

    companion object {
        /**
         * Registers the NativeSurface bridge when the app does not list it. Plugins built on Native Surface call
         * this from `load()`, so apps never install or register Native Surface themselves.
         */
        @JvmStatic
        fun ensureRegistered(bridge: Bridge?) {
            if (bridge == null || bridge.getPlugin("NativeSurface") != null) return
            bridge.registerPlugin(CapacitorNativeSurfacePlugin::class.java)
        }
    }

    override fun load() {
        super.load()
        NativeSurfaceManager.setApplicationContext(context.applicationContext)
        NativeSurfaceManager.ensureBuiltinsRegistered()
        NativeSurfaceRegistry.registerViewProvider(DemoNativeGlassViewProvider { surfaceId, count ->
            val payload = JSObject().apply {
                put("surfaceId", surfaceId)
                put("event", "tap")
                put("count", count)
            }
            notifyListeners("nativeViewEvent", payload)
        })
        NativeSurfaceRegistry.registerViewProvider(DemoNativePopupViewProvider { surfaceId, action, count ->
            val payload = JSObject().apply {
                put("surfaceId", surfaceId)
                put("event", action)
                put("count", count)
            }
            notifyListeners("nativeViewEvent", payload)
        })
    }

    @PluginMethod
    fun getPluginVersion(call: PluginCall) {
        call.resolve(JSObject().apply { put("version", pluginVersion) })
    }

    override fun handleOnDestroy() {
        NativeSurfaceManager.stopAll()
        bridge?.activity?.runOnUiThread { nativeViewHost.unmountAll() }
        super.handleOnDestroy()
    }

    @PluginMethod
    fun getTransportInfo(call: PluginCall) {
        try {
            val (port, token) = NativeSurfaceManager.ensureTransportRunning()
            call.resolve(JSObject().apply {
                put("port", port)
                put("token", token)
                put("platform", "android")
                put("supportsHardwareEncode", true)
                put("supportsSameLayer", false)
            })
        } catch (t: Throwable) {
            call.reject("Failed to start local transport: ${t.message}")
        }
    }

    @PluginMethod
    fun listProducers(call: PluginCall) {
        NativeSurfaceManager.ensureBuiltinsRegistered()
        val arr = JSArray()
        for (p in NativeSurfaceRegistry.registeredProducerTypes()) arr.put(p)
        call.resolve(JSObject().apply { put("producers", arr) })
    }

    @PluginMethod
    fun listViewProviders(call: PluginCall) {
        NativeSurfaceManager.ensureBuiltinsRegistered()
        val arr = JSArray()
        for (p in NativeSurfaceRegistry.registeredViewProviderTypes()) arr.put(p)
        call.resolve(JSObject().apply { put("viewProviders", arr) })
    }

    @PluginMethod
    fun startSurface(call: PluginCall) {
        val surfaceId = call.getString("surfaceId")
        if (surfaceId.isNullOrEmpty()) {
            call.reject("surfaceId is required")
            return
        }
        val producer = call.getString("producer") ?: "demo-metal"
        val width = call.getInt("width") ?: 640
        val height = call.getInt("height") ?: 480
        val fps = call.getInt("fps") ?: 60
        val bitrate = call.getInt("bitrate") ?: 12_000_000
        val alpha = call.getBoolean("alpha") ?: false
        val opts = mutableMapOf<String, String>()
        call.getObject("options")?.let { obj ->
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                opts[k] = obj.optString(k, "")
            }
        }

        val config = NativeSurfaceConfig(
            surfaceId = surfaceId,
            width = width,
            height = height,
            fps = fps,
            bitrate = bitrate,
            stackedAlpha = alpha,
            options = opts
        )

        try {
            val (port, token) = NativeSurfaceManager.startSurface(producer, config)
            call.resolve(JSObject().apply {
                put("surfaceId", surfaceId)
                put("port", port)
                put("token", token)
                put("width", config.alignedWidth)
                put("height", config.alignedHeight)
                put("codedHeight", config.codedHeight)
                put("stackedAlpha", config.stackedAlpha)
            })
        } catch (t: Throwable) {
            call.reject("Failed to start surface '$surfaceId': ${t.message}")
        }
    }

    @PluginMethod
    fun stopSurface(call: PluginCall) {
        val surfaceId = call.getString("surfaceId")
        if (surfaceId.isNullOrEmpty()) {
            call.reject("surfaceId is required")
            return
        }
        NativeSurfaceManager.stopSurface(surfaceId)
        call.resolve()
    }

    @PluginMethod
    fun sendSurfaceCommand(call: PluginCall) {
        val surfaceId = call.getString("surfaceId")
        if (surfaceId.isNullOrEmpty()) {
            call.reject("surfaceId is required")
            return
        }
        val command = call.getString("command")
        if (command.isNullOrEmpty()) {
            call.reject("command is required")
            return
        }
        val payload = mutableMapOf<String, String>()
        call.getObject("payload")?.let { obj ->
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                payload[k] = obj.optString(k, "")
            }
        }
        try {
            val res = NativeSurfaceManager.sendCommand(surfaceId, command, payload)
            val resultObj = JSObject()
            res?.forEach { (k, v) -> resultObj.put(k, v) }
            call.resolve(JSObject().apply { put("result", resultObj) })
        } catch (t: Throwable) {
            call.reject("Failed to send command '$command' to '$surfaceId': ${t.message}")
        }
    }

    @PluginMethod
    fun mountNativeView(call: PluginCall) {
        val surfaceId = call.getString("surfaceId") ?: return call.reject("surfaceId is required")
        val viewType = call.getString("viewType") ?: "demo-native-glass"
        val placement = call.getString("placement") ?: "overlay"
        val rect = call.getObject("rect") ?: return call.reject("rect is required")
        val opts = mutableMapOf<String, String>()
        call.getObject("options")?.let { obj ->
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                opts[k] = obj.optString(k, "")
            }
        }

        val density = context.resources.displayMetrics.density
        val x = (rect.getDouble("x") * density).roundToInt()
        val y = (rect.getDouble("y") * density).roundToInt()
        val w = (rect.getDouble("width") * density).roundToInt()
        val h = (rect.getDouble("height") * density).roundToInt()

        bridge.activity.runOnUiThread {
            try {
                val resolved = nativeViewHost.mount(surfaceId, viewType, bridge.webView, x, y, w, h, placement, opts)
                call.resolve(JSObject().apply {
                    put("surfaceId", surfaceId)
                    put("resolvedPlacement", resolved)
                })
            } catch (t: Throwable) {
                call.reject("mountNativeView failed: ${t.message}")
            }
        }
    }

    @PluginMethod
    fun updateNativeView(call: PluginCall) {
        val surfaceId = call.getString("surfaceId") ?: return call.reject("surfaceId is required")
        val rect = call.getObject("rect") ?: return call.reject("rect is required")
        val visible = call.getBoolean("visible") ?: true
        val density = context.resources.displayMetrics.density
        val x = (rect.getDouble("x") * density).roundToInt()
        val y = (rect.getDouble("y") * density).roundToInt()
        val w = (rect.getDouble("width") * density).roundToInt()
        val h = (rect.getDouble("height") * density).roundToInt()

        val clipObj = call.getObject("clipRect")
        val clip = clipObj?.let {
            val cx = ((it.getDouble("x") - rect.getDouble("x")) * density).roundToInt()
            val cy = ((it.getDouble("y") - rect.getDouble("y")) * density).roundToInt()
            val cw = (it.getDouble("width") * density).roundToInt()
            val ch = (it.getDouble("height") * density).roundToInt()
            Rect(cx, cy, cx + cw, cy + ch)
        }

        bridge.activity.runOnUiThread {
            nativeViewHost.update(surfaceId, x, y, w, h, clip, visible)
            call.resolve()
        }
    }

    @PluginMethod
    fun unmountNativeView(call: PluginCall) {
        val surfaceId = call.getString("surfaceId") ?: return call.reject("surfaceId is required")
        bridge.activity.runOnUiThread {
            nativeViewHost.unmount(surfaceId)
            call.resolve()
        }
    }
}
