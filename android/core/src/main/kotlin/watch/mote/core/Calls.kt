package watch.mote.core

/** A call of the page over `moteHostPort` (host-interface: "Calls"). Whatever comes is read as hostile. */
class Call(val id: Long, val what: String, val args: Map<String, Any?>) {
  fun ok(value: Any?) = Json.write(mapOf("id" to id, "ok" to true, "value" to value))
  fun refused(word: String) = Json.write(mapOf("id" to id, "ok" to false, "error" to word))

  companion object {
    /** Null: no call of the page's top window, and nobody gets an answer. */
    fun read(text: String?, mainFrame: Boolean): Call? {
      if (!mainFrame || text == null) return null
      val m = Json.readObject(text) ?: return null
      val id = m["id"] as? Long ?: return null
      val what = m["do"] as? String ?: return null
      if (id < 1) return null
      @Suppress("UNCHECKED_CAST")
      val args = if ("args" in m) m["args"] as? Map<String, Any?> ?: return null else emptyMap()
      return Call(id, what, args)
    }

    /** Said to the page without being asked. */
    fun event(name: String, value: Map<String, Any?>) = Json.write(mapOf("event" to name, "value" to value))
  }
}
