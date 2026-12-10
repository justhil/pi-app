package dev.pi.remote.net

import dev.pi.remote.crypto.KeyPair
import dev.pi.remote.protocol.AppInfo
import dev.pi.remote.protocol.ClientCaps
import dev.pi.remote.protocol.HelloParams
import kotlin.system.measureTimeMillis
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking

class HostConnectionTest {

    @Test
    fun happyEyeballsWinsInMillisecondsWithoutWaitingForDeadEndpoints() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        try {
            val conn = HostConnection(
                scope = scope,
                endpoints = listOf("ws://192.0.2.1:47900", "ws://192.168.1.50:47900", "ws://100.88.1.9:47900"),
                hostPub = KeyPair.generate().pub,
                identity = KeyPair.generate(),
                deviceName = "test",
                platform = "jvm",
                hello = HelloParams(AppInfo("test", "1", "jvm"), ClientCaps(emptyList(), emptyList(), emptyList())),
            )

            var ordered: List<String> = emptyList()
            val elapsedMs = measureTimeMillis {
                ordered = conn.raceEndpointsHappyEyeballs(
                    listOf("ws://192.0.2.1:47900", "ws://192.168.1.50:47900", "ws://100.88.1.9:47900"),
                ) { ep, _ ->
                    when {
                        // Stale/unreachable NIC that hangs for full 1.4s connect timeout
                        ep.contains("192.0.2.1") -> {
                            delay(1400)
                            false
                        }
                        // Fast home Wi-Fi LAN IP responds in 4ms (after 55ms stagger)
                        ep.contains("192.168.1.50") -> {
                            delay(4)
                            true
                        }
                        // Slower overlay responds in 220ms
                        else -> {
                            delay(220)
                            true
                        }
                    }
                }
            }

            assertEquals("ws://192.168.1.50:47900", ordered.first())
            assertEquals(3, ordered.size)
            assertTrue(elapsedMs < 350L, "Expected Happy Eyeballs race to finish in <350ms, took ${elapsedMs}ms")
        } finally {
            scope.cancel()
        }
    }
}
