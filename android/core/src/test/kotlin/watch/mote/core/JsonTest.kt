package watch.mote.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class JsonTest {
  @Test fun `reads every kind of value`() {
    val v = Json.readObject(""" { "a" : 1, "b":[true,false,null,-2.5e1,{}, []], "c":{"d":"x\"\\\/\b\f\n\r\t\u00e9"} } """)!!
    assertEquals(1L, v["a"])
    assertEquals(listOf(true, false, null, -25.0, emptyMap<String, Any?>(), emptyList<Any?>()), v["b"])
    assertEquals(mapOf("d" to "x\"\\/\b\u000c\n\r\t\u00e9"), v["c"])
    assertEquals(emptyMap<String, Any?>(), Json.readObject("{}"))
  }

  @Test fun `refuses what is not exactly one object`() {
    for (bad in listOf(
      "", " ", "1", "[]", "null", "{", "{\"a\"", "{\"a\":", "{\"a\":1", "{\"a\":1,}", "{a:1}", "{\"a\":1}x", "{\"a\" 1}", "{\"a\":1 \"b\":2}",
      "{\"a\":01}", "{\"a\":+1}", "{\"a\":1.}", "{\"a\":-}", "{\"a\":99999999999999999999}", "{\"a\":tru}", "{\"a\":nul", "{\"a\":[1,]}", "{\"a\":[1 2]}", "{\"a\":[",
      "{\"a\":\"\n\"}", "{\"a\":\"\\x\"}", "{\"a\":\"\\u12g4\"}", "{\"a\":\"\\u1", "{\"a\":\"", "{\"a\":1,\"a\":2}",
    )) assertNull(bad, Json.readObject(bad))
  }

  @Test fun `refuses what is too long or too deep`() {
    fun deep(n: Int) = "{\"a\":" + "[".repeat(n) + "]".repeat(n) + "}"
    assertEquals(1, Json.readObject(deep(Json.MAX_DEPTH))!!.size)
    assertNull(Json.readObject(deep(Json.MAX_DEPTH + 1)))
    assertEquals(0, Json.readObject("{}".padEnd(Json.MAX_LENGTH))!!.size)
    assertNull(Json.readObject("{}".padEnd(Json.MAX_LENGTH + 1)))
  }

  @Test fun `writes text that is safe in a script and reads back the same`() {
    val odd = "</script>\u2028\u2029\"\\\u0000\n\ud83d\ude00\ud800é"
    val text = Json.write(mapOf("a" to odd, "n" to 5, "l" to 6L))
    assertEquals(false, text.any { it == '<' || it == '\u2028' || it == '\u2029' || it < ' ' })
    assertEquals(mapOf("a" to odd, "n" to 5L, "l" to 6L), Json.readObject(text))
    assertThrows(IllegalArgumentException::class.java) { Json.write(mapOf("a" to listOf(1))) }
    assertEquals(mapOf("d" to 0.07), Json.readObject(Json.write(mapOf("d" to 0.07))))
    assertThrows(IllegalArgumentException::class.java) { Json.write(mapOf("a" to Double.NaN)) }
  }
}
