package app.crosstalk.android

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import java.net.InetAddress
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal fun Context.lanPermissionMissing() = Build.VERSION.SDK_INT >= 37 &&
    checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) != PackageManager.PERMISSION_GRANTED

/** DNS can point a public-looking name at a private computer. Never resolve it on the UI thread. */
internal suspend fun Context.requiresLan(origin: String) = lanPermissionMissing() && withContext(Dispatchers.IO) {
    HubAddress.needsLan(origin) { host ->
        runCatching { InetAddress.getAllByName(host).mapNotNull { it.hostAddress } }.getOrDefault(emptyList())
    }
}

/** A refused grant can still leave a working route through a VPN. Always try it. */
@Composable
internal fun rememberLanAccess(connect: (Boolean) -> Unit): (String?) -> Unit {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var checking by remember { mutableStateOf(false) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        checking = false
        connect(allowed)
    }
    return { home ->
        if (!checking) {
            checking = true
            scope.launch {
                if (home != null && context.requiresLan(home)) permission.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
                else {
                    checking = false
                    connect(true)
                }
            }
        }
    }
}
