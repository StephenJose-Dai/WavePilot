  // Only access the user-selected recording folder. No broad storage permission.
  private fun interface DeviceReply { fun postMessage(data:String) }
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
  private fun folderCommand(raw:String,reply:DeviceReply){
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
  private var audioReply: DeviceReply? = null
  private val askAudio = registerForActivityResult(
    androidx.activity.result.contract.ActivityResultContracts.RequestPermission()
  ) { granted ->
    val reply=audioReply
    audioReply=null
    mainLoop.postDelayed({
      val ok=permitted(android.Manifest.permission.RECORD_AUDIO)
      runCatching {reply?.postMessage(if(ok)"granted" else "denied")}
    },if(granted)0L else 350L)
  }

  private val mainLoop=android.os.Handler(android.os.Looper.getMainLooper())
  private fun permitted(name:String)=checkSelfPermission(name)==android.content.pm.PackageManager.PERMISSION_GRANTED
  private val fineLocation=android.Manifest.permission.ACCESS_FINE_LOCATION
  private val coarseLocation=android.Manifest.permission.ACCESS_COARSE_LOCATION
  private val locations by lazy { getSystemService(LOCATION_SERVICE) as android.location.LocationManager }
  private val audioManager by lazy { getSystemService(AUDIO_SERVICE) as android.media.AudioManager }
  private fun locationGrant()=when {
    permitted(fineLocation) -> "fine"
    permitted(coarseLocation) -> "coarse"
    else -> "prompt"
  }
  private fun locationEnabled():Boolean = runCatching {
    if(android.os.Build.VERSION.SDK_INT>=28) locations.isLocationEnabled
    else listOf("network","gps").any {locations.isProviderEnabled(it)}
  }.getOrDefault(false)
  private var locationReply: (() -> Unit)?=null
  private val askLocation=registerForActivityResult(
      androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()
  ) {
    val done=locationReply
    locationReply=null
    // Re-read effective permissions, including vendor permission managers and approximate grants.
    mainLoop.postDelayed({done?.invoke()},if(locationGrant()=="prompt")350L else 0L)
  }
  private var activeFix: (() -> Unit)?=null
  private fun requestFix(send:(Any)->Unit) {
    if(activeFix!=null){send("busy");return}
    if(locationGrant()=="prompt"){send("denied");return}
    if(!locationEnabled()){send("disabled");return}
    val providers=runCatching {locations.getProviders(true)}.getOrDefault(emptyList())
        .filter {it=="gps" || it=="network" || it=="fused"}
    var best:android.location.Location?=null
    var finished=false
    lateinit var listener:android.location.LocationListener
    lateinit var timeout:Runnable
    fun finish(){
      if(finished)return
      finished=true
      activeFix=null
      mainLoop.removeCallbacks(timeout)
      runCatching {locations.removeUpdates(listener)}
      val loc=best
      when {
        locationGrant()=="prompt" -> send("denied")
        !locationEnabled() -> send("disabled")
        loc==null -> send("waiting")
        else -> send(org.json.JSONObject().put("timestamp",loc.time)
            .put("source","Android "+(loc.provider?:"system"))
            .put("coords",org.json.JSONObject().put("latitude",loc.latitude)
              .put("longitude",loc.longitude).put("accuracy",loc.accuracy.toDouble())))
      }
    }
    fun accept(loc:android.location.Location){
      val age=(android.os.SystemClock.elapsedRealtimeNanos()-loc.elapsedRealtimeNanos)/1000000L
      if(finished || age !in 0L..25000L || loc.accuracy<=0 || !loc.accuracy.isFinite()
        || loc.latitude !in -90.0..90.0 || loc.longitude !in -180.0..180.0)return
      val prev=best
      if(prev==null || loc.accuracy<prev.accuracy ||
          (loc.accuracy==prev.accuracy && loc.time>prev.time))best=loc
    }
    timeout=Runnable {finish()}
    listener=object:android.location.LocationListener {
      override fun onLocationChanged(location:android.location.Location){
        accept(location)
        if((best?.accuracy ?: Float.MAX_VALUE)<=100f)finish()
      }
      override fun onProviderEnabled(provider:String){}
      override fun onProviderDisabled(provider:String){}
      @Suppress("DEPRECATION")
      override fun onStatusChanged(provider:String?,status:Int,extras:android.os.Bundle?){}
    }
    activeFix={finish()}
    var started=false
    for(provider in providers){
      runCatching {locations.getLastKnownLocation(provider)?.let {accept(it)}}
      runCatching {
        locations.requestLocationUpdates(provider,0L,0f,listener,android.os.Looper.getMainLooper())
        started=true
      }
    }
    mainLoop.postDelayed(timeout,when {
      !started -> 0L
      (best?.accuracy ?: Float.MAX_VALUE)<=100f -> 1200L
      else -> 8000L
    })
  }

  // Device enumeration never opens the microphone. AudioRecord is owned by
  // a single worker and released on stop, loss of foreground or stalled reads.
  private fun inputs()=audioManager.getDevices(android.media.AudioManager.GET_DEVICES_INPUTS)
      .filter {it.type!=android.media.AudioDeviceInfo.TYPE_TELEPHONY &&
               it.type!=android.media.AudioDeviceInfo.TYPE_FM_TUNER}
      .sortedBy {it.type!=android.media.AudioDeviceInfo.TYPE_BUILTIN_MIC}
  private val micIo=java.util.concurrent.Executors.newSingleThreadExecutor()
  @Volatile private var currentMic=""
  private var recorder:android.media.AudioRecord?=null
  private val micIdle=Runnable { stopInput() }
  private val enhancements=mutableListOf<android.media.audiofx.AudioEffect>()
  private fun setEffects(rec:android.media.AudioRecord,req:org.json.JSONObject){
    val id=rec.audioSessionId
    fun enable(flag:String,make:()->android.media.audiofx.AudioEffect?){
      if(req.optBoolean(flag))runCatching {
        make()?.let { enhancements.add(it);it.enabled=true }
      }
    }
    enable("agc"){android.media.audiofx.AutomaticGainControl.create(id)}
    enable("noise"){android.media.audiofx.NoiseSuppressor.create(id)}
    enable("echo"){android.media.audiofx.AcousticEchoCanceler.create(id)}
  }
  private fun releaseInput(){
    enhancements.forEach { effect -> runCatching {effect.release()} }
    enhancements.clear()
    val old=recorder
    recorder=null
    runCatching {old?.stop()}
    runCatching {old?.release()}
  }
  private fun stopInput(){
    currentMic=""
    mainLoop.removeCallbacks(micIdle)
    if(!micIo.isShutdown)micIo.execute {releaseInput()}
  }
  private fun openInput(device:String):android.media.AudioRecord {
    val devices=runCatching {inputs()}.getOrDefault(emptyList())
    val preferred=devices.firstOrNull {"android:"+it.id==device}
        ?:devices.firstOrNull {it.type==android.media.AudioDeviceInfo.TYPE_BUILTIN_MIC}
    val mono=android.media.AudioFormat.CHANNEL_IN_MONO
    val pcm=android.media.AudioFormat.ENCODING_PCM_16BIT
    for(rate in intArrayOf(8000,48000,16000,44100)){
      val min=android.media.AudioRecord.getMinBufferSize(rate,mono,pcm)
      if(min<=0)continue
      var trial:android.media.AudioRecord?=null
      try {
        val rec=android.media.AudioRecord(android.media.MediaRecorder.AudioSource.MIC,rate,mono,pcm,
            maxOf(min*2,rate/2))
        trial=rec
        if(rec.state==android.media.AudioRecord.STATE_INITIALIZED){
          if(preferred!=null)runCatching {rec.setPreferredDevice(preferred)}
          rec.startRecording()
          if(rec.recordingState==android.media.AudioRecord.RECORDSTATE_RECORDING)return rec
        }
      } catch(_:Exception){}
      runCatching {trial?.release()}
    }
    error("没有可用的麦克风采样模式")
  }
  private fun readPcm(id:String):org.json.JSONArray {
    val rec=checkNotNull(recorder)
    val raw=ShortArray(rec.sampleRate*60/1000)
    val until=android.os.SystemClock.elapsedRealtime()+1300L
    var offset=0
    while(offset<raw.size){
      check(id==currentMic && android.os.SystemClock.elapsedRealtime()<until)
      val n=rec.read(raw,offset,raw.size-offset,android.media.AudioRecord.READ_NON_BLOCKING)
      check(n>=0)
      if(n==0)Thread.sleep(4) else offset+=n
    }
    val result=org.json.JSONArray()
    for(i in 0 until 480){
      val start=i*raw.size/480
      val end=(i+1)*raw.size/480
      var sum=0
      for(j in start until end)sum+=raw[j]
      result.put(sum/(end-start))
    }
    return result
  }
  private fun phoneCommand(raw:String,reply:DeviceReply){
    val req=runCatching {org.json.JSONObject(raw)}.getOrNull() ?: return
    val token=req.optInt("id")
    fun respond(value:Any,ok:Boolean=true){
      val data=org.json.JSONObject().put("id",token).put("ok",ok).put("value",value).toString()
      runOnUiThread {runCatching {reply.postMessage(data)}}
    }
    fun permission(asked:Boolean=false){
      val grant=locationGrant()
      respond(org.json.JSONObject().put("grant",if(asked && grant=="prompt")"denied" else grant)
        .put("enabled",locationEnabled()))
    }
    try {
      when(val op=req.optString("cmd")){
        "permission" -> permission()
        "authorize" -> if(locationGrant()!="prompt")permission()
          else if(locationReply!=null)respond("正在请求定位授权",false)
          else {
            locationReply={permission(true)}
            try {askLocation.launch(arrayOf(fineLocation,coarseLocation))}
            catch(e:Exception){locationReply=null;throw e}
          }
        "locate" -> requestFix {respond(it)}
        "volume" -> {
          val disk=android.os.StatFs(filesDir.absolutePath)
          respond(org.json.JSONObject().put("total",disk.totalBytes).put("available",disk.availableBytes))
        }
        "list" -> {
          val devices=org.json.JSONArray()
          for(d in inputs()){
            val builtIn=d.type==android.media.AudioDeviceInfo.TYPE_BUILTIN_MIC
            devices.put(org.json.JSONObject().put("deviceId","android:"+d.id)
                .put("label",if(builtIn)"内置麦克风" else d.productName.toString()))
          }
          respond(devices)
        }
        "start","read","stop" -> {
          val id=req.getString("session")
          require(id.isNotBlank())
          if(op=="stop"){
            if(id==currentMic)stopInput()
            respond(true)
            return
          }
          check(hasWindowFocus() && permitted(android.Manifest.permission.RECORD_AUDIO))
          if(op=="start")currentMic=id
          check(id==currentMic)
          mainLoop.removeCallbacks(micIdle)
          mainLoop.postDelayed(micIdle,2000)
          micIo.execute {
            if(id!=currentMic){respond("采音已结束",false);return@execute}
            try {
              if(op=="start"){
                releaseInput()
                val rec=openInput(req.optString("device"))
                recorder=rec
                setEffects(rec,req)
              }
              respond(readPcm(id))
            } catch(_:Exception){
              releaseInput()
              respond("未能读取麦克风，请检查设备占用和系统麦克风开关",false)
            }
          }
        }
        else -> respond("不支持的设备操作",false)
      }
    } catch(_:Exception){respond("无法访问系统设备",false)}
  }
  override fun onPause(){
    stopInput()
    super.onPause()
  }
  override fun onStop(){
    activeFix?.invoke()
    super.onStop()
  }
  override fun onDestroy(){
    stopInput()
    closePorts()
    micIo.shutdown()
    treeIo.shutdown()
    super.onDestroy()
  }

  private fun accessCommand(raw:String,reply:DeviceReply){
    val permission = android.Manifest.permission.RECORD_AUDIO
    val allowed = checkSelfPermission(permission) == android.content.pm.PackageManager.PERMISSION_GRANTED
    when (raw) {
      "settings" -> {
        val intent = android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
          android.net.Uri.parse("package:" + packageName))
        if (intent.resolveActivity(packageManager) != null) startActivity(intent)
      }
      "mic" -> if (allowed) reply.postMessage("granted") else if (audioReply == null) {
        audioReply = reply
        try {askAudio.launch(permission)}
        catch(_:Exception){audioReply=null;reply.postMessage("unknown")}
      }
      "status" -> reply.postMessage(if (allowed) "granted" else "prompt")
      else -> Unit
    }
  }

  private val trustedOrigins=setOf("http://tauri.localhost","https://tauri.localhost")
  private val channels=mapOf(
    "WaveDevice" to ::phoneCommand,
    "WaveFolders" to ::folderCommand,
    "WaveAccess" to ::accessCommand
  )
  // Older vendor WebViews may lack AndroidX WEB_MESSAGE_LISTENER. Transfer
  // ports to the top-level local document only, never to a map subframe.
  private val legacyPorts=mutableListOf<android.webkit.WebMessagePort>()
  private fun connectPorts(view:android.webkit.WebView,attempt:Int=0){
    if(isDestroyed || isFinishing || attempt>=100 || legacyPorts.isNotEmpty())return
    fun retry(){view.postDelayed({connectPorts(view,attempt+1)},150L)}
    val uri=android.net.Uri.parse(view.url?:"")
    val origin=uri.scheme+"://"+uri.authority
    if(origin !in trustedOrigins){retry();return}
    view.evaluateJavascript("window.wpPortsReady === true") { ready ->
      if(isDestroyed || isFinishing)return@evaluateJavascript
      if(ready!="true"){retry();return@evaluateJavascript}
      try {
        val ports=channels.values.map { dispatch ->
          val pair=view.createWebMessageChannel()
          val local=pair[0]
          legacyPorts.add(local)
          local.setWebMessageCallback(object:android.webkit.WebMessagePort.WebMessageCallback(){
            override fun onMessage(port:android.webkit.WebMessagePort,message:android.webkit.WebMessage){
              message.data?.let { raw ->
                dispatch(raw,DeviceReply { data -> local.postMessage(android.webkit.WebMessage(data)) })
              }
            }
          })
          pair[1]
        }.toTypedArray()
        view.postWebMessage(android.webkit.WebMessage("wavepilot-device-ports",ports),android.net.Uri.parse(origin))
      }catch(_:Exception){
        closePorts()
        retry()
      }
    }
  }
  private fun closePorts(){
    legacyPorts.forEach {port -> runCatching {port.close()} }
    legacyPorts.clear()
  }

  override fun onWebViewCreate(webView: android.webkit.WebView) {
    super.onWebViewCreate(webView)
    webView.setOnLongClickListener { true }
    webView.settings.apply {
      setSupportZoom(false)
      builtInZoomControls = false
      displayZoomControls = false
    }
    if(!androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.WEB_MESSAGE_LISTENER)){
      connectPorts(webView)
      return
    }
    channels.forEach { (name,dispatch) ->
      androidx.webkit.WebViewCompat.addWebMessageListener(webView,name,trustedOrigins) { _, msg, _, main, reply ->
        if(main)msg.data?.let { raw -> dispatch(raw,DeviceReply {data -> reply.postMessage(data)}) }
      }
    }
  }
