package uk.co.nearmade

import javax.crypto.KeyGenerator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionTokenTest {
    private val aes = KeyGenerator.getInstance("AES")
    private var key = aes.generateKey()
    private var record: String? = null
    private val store = SessionToken({ key }, { key = aes.generateKey() }) { record = it }

    @Test fun migrationAndLogout() {
        assertEquals("old session", store.restore(null, "old session"))
        val first = record
        assertTrue(first != null && !first.contains("old session"))
        assertEquals("old session", store.restore(first, null))
        store.save("old session")
        assertNotEquals(first, record)
        store.save(null)
        assertNull(record)
    }

    @Test fun lostKeyOrUnreadableRecordRequiresSignIn() {
        store.save("private")
        key = aes.generateKey()
        assertNull(store.restore(record, "no fallback"))
        assertNull(record)
        assertNull(store.restore("bad record", null))
        store.save("new session")
        assertEquals("new session", store.restore(record, null))
    }

    @Test fun unavailableKeystoreClearsLegacyData() {
        record = "legacy"
        val unavailable = SessionToken({ error("unavailable") }, { error("unavailable") }) { record = it }
        assertNull(unavailable.restore(null, record))
        assertNull(record)
    }
}
