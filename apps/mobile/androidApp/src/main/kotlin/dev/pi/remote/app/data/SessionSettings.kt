package dev.pi.remote.app.data

import dev.pi.remote.net.RemoteApi
import dev.pi.remote.protocol.CapabilityRow
import dev.pi.remote.protocol.ModelListResult
import dev.pi.remote.protocol.PurgeStateResult
import dev.pi.remote.protocol.SessionState
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

/** Provider lists belong to the computer. Current model, thinking level and persona belong
 * to one conversation and must never be borrowed from the last conversation we visited. */
internal data class SessionSettings(
    val models: ModelListResult? = null,
    val capabilities: List<CapabilityRow> = emptyList(),
    val warming: String? = null,
    val purge: PurgeStateResult? = null,
) {
    companion object {
        fun cached(meta: HostMetaCache, key: String, state: SessionState?) = SessionSettings(
            meta.models?.copy(current = state?.model, thinking = state?.thinking,
                availableThinking = state?.availableThinking.orEmpty()),
            meta.capabilitiesBySession[key].orEmpty(),
            meta.cacheWarming,
            meta.purge?.copy(session = null),
        )
    }

    fun rememberIn(meta: HostMetaCache, key: String): HostMetaCache {
        val recent = (meta.capabilitiesBySession - key).entries.toList().takeLast(19)
            .associate { it.key to it.value } + (key to capabilities)
        return meta.copy(
            models = models?.copy(current = null, thinking = null, availableThinking = emptyList()) ?: meta.models,
            capabilitiesBySession = recent,
            cacheWarming = warming ?: meta.cacheWarming,
            purge = purge?.copy(session = null) ?: meta.purge,
        )
    }

    suspend fun refresh(client: RemoteApi, key: String): SessionSettings = coroutineScope {
        val list = async { runCatching { client.models(key) }.getOrNull() }
        val caps = async { runCatching { client.capabilities(key) }.getOrNull() }
        val cache = async { runCatching { client.cacheWarming() }.getOrNull() }
        val personas = async { runCatching { client.purge(key) }.getOrNull() }
        copy(
            models = list.await() ?: models,
            capabilities = caps.await() ?: capabilities,
            warming = cache.await() ?: warming,
            purge = personas.await() ?: purge,
        )
    }
}

internal sealed interface SettingChange {
    suspend fun apply(client: RemoteApi, key: String, current: SessionSettings): SessionSettings

    data class Model(val id: String) : SettingChange {
        override suspend fun apply(client: RemoteApi, key: String, current: SessionSettings): SessionSettings {
            val value = client.setModel(key, id).model
            // Changing models may change the allowed thinking levels.
            val next = runCatching { client.models(key) }.getOrNull() ?: current.models?.copy(current = value)
            return current.copy(models = next)
        }
    }

    data class Thinking(val level: String) : SettingChange {
        override suspend fun apply(client: RemoteApi, key: String, current: SessionSettings): SessionSettings {
            val actual = client.setThinking(key, level).level
            return current.copy(models = current.models?.copy(thinking = actual))
        }
    }

    data class Warming(val mode: String) : SettingChange {
        override suspend fun apply(client: RemoteApi, key: String, current: SessionSettings) =
            current.copy(warming = client.setCacheWarming(mode))
    }

    data class Capability(val id: String, val enabled: Boolean) : SettingChange {
        override suspend fun apply(client: RemoteApi, key: String, current: SessionSettings): SessionSettings {
            var on = client.setCapability(key, id, enabled).enabled
            // Earlier desktops allow both providers. Reconcile only when the reply says both are active.
            if (id == "browser" || id == "chrome") {
                val other = if (id == "browser") "chrome" else "browser"
                if (other in on) on = client.setCapability(key, other, false).enabled
            }
            check((id in on) == enabled)
            return current.copy(capabilities = current.capabilities.map { it.copy(enabled = it.id in on) })
        }
    }

    data class Persona(val enabled: Boolean, val id: String?, val mode: String) : SettingChange {
        override suspend fun apply(client: RemoteApi, key: String, current: SessionSettings) =
            current.copy(purge = client.setPurge(key, enabled, id, mode))
    }
}
