  // Only access the user-selected recording folder. No broad storage permission.
  private val treePrefs by lazy { getSharedPreferences("wp-recordings", MODE_PRIVATE) }
  private val treeIo = java.util.concurrent.Executors.newSingleThreadExecutor()
  private val treeFlags = android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION or
      android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION
  private var folderWaiting: ((android.net.Uri?) -> Unit)? = null
  private val askFolder = registerForActivityResult(
    androidx.activity.result.contract.ActivityResultContracts.OpenDocumentTree()
  ) { uri ->
    val done = folderWaiting
    folderWaiting = null
    done?.invoke(uri)
  }
  private fun folderCheck(tree: android.net.Uri, take:Boolean): String {
    val cr=contentResolver
    val previous=treePrefs.getString("tree",null)
    if(take)cr.takePersistableUriPermission(tree,treeFlags)
    try {
      check(cr.persistedUriPermissions.any {it.uri==tree && it.isReadPermission && it.isWritePermission})
      val id=android.provider.DocumentsContract.getTreeDocumentId(tree)
      val parent=android.provider.DocumentsContract.buildDocumentUriUsingTree(tree,id)
      val tmp=checkNotNull(android.provider.DocumentsContract.createDocument(
          cr,parent,"application/octet-stream","WP-check-"+java.util.UUID.randomUUID()+".tmp"))
      try {
        val bytes=byteArrayOf(87,80,1,2)
        checkNotNull(cr.openOutputStream(tmp)).use {it.write(bytes)}
        checkNotNull(cr.openInputStream(tmp)).use {input ->
          for(b in bytes)check(input.read()==b.toInt())
          check(input.read()==-1)
        }
      } finally {check(android.provider.DocumentsContract.deleteDocument(cr,tmp))}
      if(take && previous!=tree.toString()){
        check(treePrefs.edit().putString("tree",tree.toString()).commit())
        if(previous!=null)runCatching {cr.releasePersistableUriPermission(android.net.Uri.parse(previous),treeFlags)}
      }
      return id
    } catch(e:Exception){
      if(take && previous!=tree.toString())runCatching {cr.releasePersistableUriPermission(tree,treeFlags)}
      throw e
    }
  }
  private fun exportRecording(tree:android.net.Uri,path:String):String {
    val src=java.io.File(path).canonicalFile
    check(src.name.matches(Regex("WP-[A-Za-z0-9_-]+[.](wav|flac|aiff)")) && src.length()>44)
    check(src.parentFile?.name=="Recordings" && src.path.startsWith(dataDir.canonicalPath+java.io.File.separator))
    val cr=contentResolver
    val id=android.provider.DocumentsContract.getTreeDocumentId(tree)
    val parent=android.provider.DocumentsContract.buildDocumentUriUsingTree(tree,id)
    val mime=when(src.extension){
      "wav" -> "audio/wav"
      "flac" -> "audio/flac"
      "aiff" -> "audio/x-aiff"
      else -> error("Invalid audio type")
    }
    val dest=checkNotNull(android.provider.DocumentsContract.createDocument(cr,parent,mime,src.name))
    try {
      val original=java.security.MessageDigest.getInstance("SHA-256")
      val duplicate=java.security.MessageDigest.getInstance("SHA-256")
      val count=checkNotNull(cr.openOutputStream(dest)).use {out ->
        java.security.DigestInputStream(src.inputStream(),original).use {it.copyTo(out)}
      }
      check(count==src.length())
      java.security.DigestInputStream(checkNotNull(cr.openInputStream(dest)),duplicate).use {input ->
        val buf=ByteArray(32768)
        var total=0L
        while(true){
          val n=input.read(buf)
          if(n<0)break
          total+=n
          check(total<=count)
        }
        check(total==count && original.digest().contentEquals(duplicate.digest()))
      }
    } catch(e:Exception){
      runCatching {android.provider.DocumentsContract.deleteDocument(cr,dest)}
      throw e
    }
    val label=runCatching {
      cr.query(dest,arrayOf(android.provider.OpenableColumns.DISPLAY_NAME),null,null,null)?.use {
        if(it.moveToFirst())it.getString(0) else null
      }
    }.getOrNull() ?: src.name
    src.delete()
    return "$id/$label"
  }
  private fun folderCommand(raw:String,reply:androidx.webkit.JavaScriptReplyProxy){
    val req=runCatching {org.json.JSONObject(raw)}.getOrNull() ?: return
    val token=req.optInt("id")
    val cmd=req.optString("cmd")
    fun send(ok:Boolean,text:String){
      val result=org.json.JSONObject().put("id",token).put("ok",ok).put("value",text).toString()
      runOnUiThread { runCatching {reply.postMessage(result)} }
    }
    fun work(selected:android.net.Uri?){
      treeIo.execute {
        try {
          val tree=selected ?: treePrefs.getString("tree",null)?.let {android.net.Uri.parse(it)}
          if(tree==null)send(false,"请先选择录音文件夹并允许访问")
          else send(true,if(cmd=="save")exportRecording(tree,req.getString("path")) else folderCheck(tree,selected!=null))
        } catch(_:Exception){send(false,"录音文件夹不可读写，请重新授权可写的本地文件夹")}
      }
    }
    when(cmd){
      "check","save" -> work(null)
      "choose" -> {
        if(folderWaiting!=null){send(false,"文件夹选择器已打开");return}
        folderWaiting={uri -> if(uri==null)send(false,"已取消文件夹授权") else work(uri)}
        try {askFolder.launch(null)}
        catch(_:Exception){folderWaiting=null;send(false,"请启用系统文件选择器")}
      }
    }
  }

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
    androidx.webkit.WebViewCompat.addWebMessageListener(webView, "WaveFolders",
      setOf("http://tauri.localhost", "https://tauri.localhost")) { _, msg, _, main, reply ->
      if (main) msg.data?.let { folderCommand(it, reply) }
    }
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
