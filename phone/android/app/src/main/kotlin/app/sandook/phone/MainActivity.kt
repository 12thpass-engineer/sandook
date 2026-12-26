package app.sandook.phone

import android.content.ContentValues
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import kotlin.concurrent.thread

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "sandook/device").setMethodCallHandler { call, result ->
            when (call.method) {
                "name" -> result.success(Build.MODEL)
                "isUnmetered" -> {
                    val manager = getSystemService(ConnectivityManager::class.java)
                    val network = manager.getNetworkCapabilities(manager.activeNetwork)
                    result.success(network?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true)
                }
                "isCharging" -> {
                    val battery = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
                    result.success((battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0)
                }
                "saveToDownloads" -> {
                    val path = call.argument<String>("path")!!
                    val name = call.argument<String>("name")!!
                    thread {
                        val saved = runCatching { saveToDownloads(File(path), name) }.getOrDefault(false)
                        runOnUiThread { result.success(saved) }
                    }
                }
                else -> result.notImplemented()
            }
        }
    }

    /** Android 10 and newer let an app add to Downloads without any permission. */
    private fun saveToDownloads(source: File, name: String): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        }
        val target = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return false
        contentResolver.openOutputStream(target)?.use { output -> source.inputStream().use { it.copyTo(output) } } ?: return false
        return true
    }
}
