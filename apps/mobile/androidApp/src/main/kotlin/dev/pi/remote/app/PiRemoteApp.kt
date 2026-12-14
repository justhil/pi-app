package dev.pi.remote.app

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner

class PiRemoteApp : Application() {
    lateinit var graph: AppGraph
        private set

    // Android 12 and older: notifications and other app-context strings follow the in-app language too.
    override fun attachBaseContext(base: android.content.Context) {
        super.attachBaseContext(dev.pi.remote.app.data.AppLocale.wrap(base))
    }

    private var warmed = false
    private fun warmReader() {
        if (warmed) return
        warmed = true
        // A widget update can start this process without a reader or an activity.
        android.os.Looper.myQueue().addIdleHandler {
            runCatching { android.webkit.WebView(this).destroy() }
            false
        }
    }

    override fun onCreate() {
        super.onCreate()
        graph = AppGraph(this)
        dev.pi.remote.app.ui.rich.NativeMath.init(this)
        // Connected while visible; repository keeps a 180 s quiet grace (and drains outboxes) after backgrounding.
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                graph.repository.onForeground()
                warmReader()
            }
            override fun onStop(owner: LifecycleOwner) = graph.repository.onBackground()
        })
        runCatching {
            val cm = getSystemService(ConnectivityManager::class.java)
            cm?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                @Volatile private var lastNetHandle: Long = -1L
                @Volatile private var lastTransportMask: Int = 0
                @Volatile private var lastValidated: Boolean = false

                override fun onAvailable(network: Network) {
                    lastNetHandle = network.networkHandle
                    graph.repository.onNetworkChanged(checkLanUpgrade = true)
                }

                override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                    val hasWifiOrEth = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                        caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                    val mask = (if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) 1 else 0) or
                        (if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) 2 else 0) or
                        (if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) 4 else 0) or
                        (if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) 8 else 0)
                    val validated = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)

                    // Trigger immediate liveness probe + LAN hot-upgrade check only on real route/validation shifts
                    if (network.networkHandle != lastNetHandle || mask != lastTransportMask || (validated && !lastValidated)) {
                        val gainedLocalLan = hasWifiOrEth && ((lastTransportMask and 9) == 0 || network.networkHandle != lastNetHandle)
                        lastNetHandle = network.networkHandle
                        lastTransportMask = mask
                        lastValidated = validated
                        graph.repository.onNetworkChanged(checkLanUpgrade = gainedLocalLan || hasWifiOrEth)
                    }
                }

                override fun onLost(network: Network) {
                    lastValidated = false
                    graph.repository.onNetworkChanged(checkLanUpgrade = false)
                }
            })
        }
    }
}
