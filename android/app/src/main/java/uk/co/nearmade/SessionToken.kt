package uk.co.nearmade

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal object SessionKey {
    private const val storeName = "AndroidKeyStore"
    private const val alias = "nearmade.session.v1"

    private fun store() = KeyStore.getInstance(storeName).apply { load(null) }

    fun get(create: Boolean): SecretKey {
        (store().getKey(alias, null) as? SecretKey)?.let { return it }
        check(create)
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, storeName)
        generator.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build())
        return generator.generateKey()
    }

    fun clear() = store().deleteEntry(alias)
}

/** Only the ciphertext and its fresh IV leave the cipher. replace also removes the old plaintext preference. */
internal class SessionToken(
    private val key: (Boolean) -> SecretKey,
    private val clearKey: () -> Unit,
    private val replace: (String?) -> Unit,
) {
    fun save(value: String?) {
        if (value == null) return replace(null)
        val encoded = try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key(true))
            check(cipher.iv.size == 12)
            Base64.getEncoder().encodeToString(cipher.iv + cipher.doFinal(value.toByteArray()))
        } catch (_: Exception) {
            discard()
            throw ApiException("Couldn't save your sign-in securely. Please sign in again.")
        }
        replace(encoded)
    }

    fun restore(encrypted: String?, legacy: String?): String? {
        if (encrypted == null) {
            if (legacy == null) return null
            return try { save(legacy); legacy } catch (_: ApiException) { null }
        }
        if (legacy != null) replace(encrypted)
        return try {
            val bytes = Base64.getDecoder().decode(encrypted)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes, 0, 12))
            cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString()
        } catch (_: Exception) {
            // A device transfer, key invalidation or damaged record requires a fresh sign-in.
            discard()
            null
        }
    }

    private fun discard() {
        replace(null)
        try { clearKey() } catch (_: Exception) { /* Keystore itself may be unavailable. */ }
    }
}
