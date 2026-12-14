  // Granting RECORD_AUDIO does not start a recorder or a microphone stream.
  private var audioReply: androidx.webkit.JavaScriptReplyProxy? = null
  private val askAudio = registerForActivityResult(
    androidx.activity.result.contract.ActivityResultContracts.RequestPermission()
  ) { granted ->
    audioReply?.postMessage(if (granted) "granted" else "denied")
    audioReply = null
  }

  override fun onWebViewCreate(webView: android.webkit.WebView) {
    super.onWebViewCreate(webView)
    webView.setOnLongClickListener { true }
    webView.settings.apply {
      setSupportZoom(false)
      builtInZoomControls = false
      displayZoomControls = false
    }
    if (!androidx.webkit.WebViewFeature.isFeatureSupported(
        androidx.webkit.WebViewFeature.WEB_MESSAGE_LISTENER)) return
    androidx.webkit.WebViewCompat.addWebMessageListener(webView, "WaveAccess",
      setOf("http://tauri.localhost", "https://tauri.localhost")) { _, message, _, main, reply ->
      if (main) {
        val permission = android.Manifest.permission.RECORD_AUDIO
        val allowed = checkSelfPermission(permission) == android.content.pm.PackageManager.PERMISSION_GRANTED
        when (message.data) {
          "settings" -> {
            val intent = android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
              android.net.Uri.parse("package:" + packageName))
            if (intent.resolveActivity(packageManager) != null) startActivity(intent)
          }
          "mic" -> if (allowed) reply.postMessage("granted") else if (audioReply == null) {
            audioReply = reply
            askAudio.launch(permission)
          }
          "status" -> reply.postMessage(if (allowed) "granted" else "prompt")
          else -> Unit
        }
      }
    }
  }
