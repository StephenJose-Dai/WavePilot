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
  // Keep the receiver running between WebView reads. A cold satellite fix can
  // take much longer than the startup dialog, especially without network fixes.
  private data class PositionSample(
      val provider:String, val lat:Double, val lon:Double, val accuracy:Double,
      val elapsed:Long, val live:Boolean, val systems:List<String> = emptyList()
  )
  private fun selectSample(samples:List<PositionSample>,now:Long):PositionSample? {
    val valid=samples.filter { now-it.elapsed in 0L..25000L && it.accuracy.isFinite() &&
        it.accuracy>0 && it.lat in -90.0..90.0 && it.lon in -180.0..180.0 }
    if(valid.isEmpty())return null
    // Never trade an accurate fix for a coarse one or replay an old satellite fix.
    val pool=valid.filter {it.accuracy<=500}.ifEmpty {valid}
    val newest=pool.maxOf {it.elapsed}
    val fresh=pool.filter {newest-it.elapsed<=6000L}
    val best=fresh.minOf {it.accuracy}
    val limit=maxOf(50.0,2*best)
    return fresh.filter {it.accuracy<=limit}.maxWithOrNull(
        compareBy<PositionSample> {"北斗" in it.systems}
          .thenBy {it.provider=="gps" && it.accuracy<=maxOf(20.0,1.25*best)}
          .thenBy {-it.accuracy}.thenBy {it.elapsed})
  }

  private var positionSession:PhonePosition?=null
  private fun stopPosition(){
    val old=positionSession
    positionSession=null
    old?.close()
  }
  private inner class PhonePosition(val grant:String) {
    private val listeners=mutableMapOf<String,android.location.LocationListener>()
    private val fixes=mutableMapOf<String,PositionSample>()
    private var statusTime=-10000L
    private var systems=emptyList<String>()
    private var registered=false
    private var visible=0
    private val idle=Runnable { if(positionSession===this)stopPosition() }
    private val satellites=object:android.location.GnssStatus.Callback(){
      override fun onSatelliteStatusChanged(status:android.location.GnssStatus){
        if(positionSession!==this@PhonePosition)return
        val used=linkedSetOf<String>()
        visible=status.satelliteCount
        for(i in 0 until visible){
          if(!status.usedInFix(i))continue
          val name=when(status.getConstellationType(i)){
            android.location.GnssStatus.CONSTELLATION_BEIDOU -> "北斗"
            android.location.GnssStatus.CONSTELLATION_GPS -> "GPS"
            android.location.GnssStatus.CONSTELLATION_GLONASS -> "GLONASS"
            android.location.GnssStatus.CONSTELLATION_GALILEO -> "Galileo"
            android.location.GnssStatus.CONSTELLATION_QZSS -> "QZSS"
            android.location.GnssStatus.CONSTELLATION_SBAS -> "SBAS"
            else -> continue
          }
          used.add(name)
        }
        systems=used.sortedBy {it!="北斗"}
        statusTime=android.os.SystemClock.elapsedRealtime()
        // The status event can arrive just after the corresponding fix.
        fixes["gps"]?.let { p ->
          if(p.live && kotlin.math.abs(statusTime-p.elapsed)<=1500L)
            fixes["gps"]=p.copy(systems=systems)
        }
      }
      override fun onStopped(){
        systems=emptyList()
        visible=0
        statusTime=-10000L
      }
    }
    private fun accept(provider:String,loc:android.location.Location,live:Boolean){
      if(positionSession!==this)return
      val elapsed=loc.elapsedRealtimeNanos/1000000L
      val age=android.os.SystemClock.elapsedRealtime()-elapsed
      if(age !in 0L..25000L || elapsed<(fixes[provider]?.elapsed ?: 0L) ||
          !loc.accuracy.isFinite() || loc.accuracy<=0 ||
          loc.latitude !in -90.0..90.0 || loc.longitude !in -180.0..180.0)return
      val matched=live && provider=="gps" && kotlin.math.abs(elapsed-statusTime)<=1500L
      fixes[provider]=PositionSample(provider,loc.latitude,loc.longitude,loc.accuracy.toDouble(),
          elapsed,live,if(matched)systems else emptyList())
    }
    @Suppress("DEPRECATION")
    fun read():org.json.JSONObject {
      mainLoop.removeCallbacks(idle)
      mainLoop.postDelayed(idle,45000L)
      for(provider in listOf("gps","network","fused")){
        if(provider=="gps" && grant!="fine")continue
        if(listeners.containsKey(provider))continue
        // Some devices expose a fused provider only to system clients.
        if(!runCatching {locations.isProviderEnabled(provider)}.getOrDefault(false))continue
        val listener=object:android.location.LocationListener {
          override fun onLocationChanged(location:android.location.Location){accept(provider,location,true)}
          override fun onProviderEnabled(name:String){}
          override fun onProviderDisabled(name:String){fixes.remove(provider)}
          @Suppress("DEPRECATION")
          override fun onStatusChanged(name:String?,status:Int,extras:android.os.Bundle?){}
        }
        runCatching {
          locations.requestLocationUpdates(provider,2000L,0f,listener,android.os.Looper.getMainLooper())
          listeners[provider]=listener
        }
        runCatching {locations.getLastKnownLocation(provider)?.let {accept(provider,it,false)}}
      }
      if(!registered && listeners.containsKey("gps")){
        registered=runCatching {locations.registerGnssStatusCallback(satellites,mainLoop)}.getOrDefault(false)
      }
      val now=android.os.SystemClock.elapsedRealtime()
      val result=org.json.JSONObject().put("gps",listeners.containsKey("gps"))
          .put("visible",if(now-statusTime in 0L..6000L)visible else 0)
      val p=selectSample(fixes.values.toList(),now) ?: return result.put("waiting",true)
      val source=when(p.provider){
        "gps" -> if("北斗" in p.systems)"Android 北斗参与定位" else "Android GNSS"
        "network" -> "Android 网络定位"
        else -> "Android 融合定位"
      }
      // Use the monotonic sample age even when GNSS UTC and the phone clock differ.
      return result.put("timestamp",System.currentTimeMillis()-(now-p.elapsed))
          .put("source",source).put("systems",org.json.JSONArray(p.systems))
          .put("coords",org.json.JSONObject().put("latitude",p.lat)
            .put("longitude",p.lon).put("accuracy",p.accuracy))
    }
    fun close(){
      mainLoop.removeCallbacks(idle)
      for(listener in listeners.values)runCatching {locations.removeUpdates(listener)}
      if(registered)runCatching {locations.unregisterGnssStatusCallback(satellites)}
      listeners.clear()
      fixes.clear()
    }
  }
  private fun requestFix():Any {
    val grant=locationGrant()
    if(grant=="prompt"){stopPosition();return "denied"}
    if(!locationEnabled()){stopPosition();return "disabled"}
    if(!lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED))return "waiting"
    if(positionSession?.grant!=grant)stopPosition()
    val session=positionSession ?: PhonePosition(grant).also {positionSession=it}
    return session.read()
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
      if(positionSession!=null && (positionSession?.grant!=grant || !locationEnabled()))stopPosition()
      respond(org.json.JSONObject().put("grant",if(asked && grant=="prompt")"denied" else grant)
        .put("enabled",locationEnabled()))
    }
    try {
      when(val op=req.optString("cmd")){
        "updatePackage" -> updatePackage(req,::respond)
        "backgroundSettings" -> {
          val details=android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            android.net.Uri.parse("package:$packageName"))
          startActivity(details)
          respond(true)
        }
        "radioService" -> {
          val service=android.content.Intent(this,WavePilotRadioService::class.java)
          WavePilotRadioService.volume=req.optDouble("volume",1.0).coerceIn(0.0,2.0)
          when(req.optString("action")){
            "start" -> if(!WavePilotRadioService.running){
              androidx.core.content.ContextCompat.startForegroundService(this,service)
              runOnUiThread { offerNotifications() }
            }else Unit
            "stop" -> stopService(service)
          }
          respond(true)
        }
        "saveReport" -> saveReport(req,::respond)
        "permission" -> permission()
        "authorize" -> if(locationGrant()!="prompt")permission()
          else if(locationReply!=null)respond("正在请求定位授权",false)
          else {
            locationReply={permission(true)}
            try {askLocation.launch(arrayOf(fineLocation,coarseLocation))}
            catch(e:Exception){locationReply=null;throw e}
          }
        "locate" -> respond(requestFix())
        "stopLocation" -> {stopPosition();respond(true)}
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
  override fun onResume(){
    super.onResume()
    WavePilotRadioService.background=false
    WavePilotRadioService.releaseOutput()
  }
  override fun onPause(){
    WavePilotRadioService.background=true
    stopInput()
    super.onPause()
  }
  override fun onStop(){
    stopPosition()
    super.onStop()
  }
  override fun onDestroy(){
    if(!isChangingConfigurations)stopService(android.content.Intent(this,WavePilotRadioService::class.java))
    stopPosition()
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

  // Only share a verified APK underneath cacheDir/WavePilotUpdates.
  private var updateWaiting: ((android.net.Uri?) -> Unit)? = null
  private val exportUpdate = registerForActivityResult(
    androidx.activity.result.contract.ActivityResultContracts.CreateDocument("application/vnd.android.package-archive")
  ) { uri ->
    val done=updateWaiting
    updateWaiting=null
    done?.invoke(uri)
  }
  private fun updatePackage(req:org.json.JSONObject,done:(Any,Boolean)->Unit){
    val name=req.optString("name")
    val cacheName=req.optString("file")
    val method=req.optString("method")
    require(name.matches(Regex("WavePilot-Android(Pad)?-(arm64-v8a|armeabi-v7a|x86|x86_64|universal)-[0-9.]+[.]apk")))
    require(cacheName.matches(Regex("wp-[0-9]+-"+Regex.escape(name))))
    require(method=="save" || method=="android")
    val file=java.io.File(cacheDir,"WavePilotUpdates/"+cacheName)
    treeIo.execute {
      try {
        val hash=java.security.MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
          val buf=ByteArray(65536)
          while(true){
            val n=input.read(buf)
            if(n<0)break
            hash.update(buf,0,n)
          }
        }
        require(hash.digest().joinToString(""){"%02x".format(it)}==req.optString("digest"))
        if(method=="android")require(packageManager.getPackageArchiveInfo(file.absolutePath,0)?.packageName==packageName)
        runOnUiThread {
          try {
            if(method=="save"){
              check(updateWaiting==null)
              updateWaiting={ uri ->
                if(uri==null)done("cancelled",true)
                else treeIo.execute {
                  try {
                    checkNotNull(contentResolver.openOutputStream(uri,"wt")).use { out ->
                      file.inputStream().use { it.copyTo(out,65536) }
                    }
                    done(name,true)
                  } catch(_:Exception){done("无法保存安装包，请检查目录和空间",false)}
                }
              }
              exportUpdate.launch(name)
            }else if(android.os.Build.VERSION.SDK_INT>=26 && !packageManager.canRequestPackageInstalls()){
              startActivity(android.content.Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                android.net.Uri.parse("package:"+packageName)))
              done("permission",true)
            }else{
              val uri=androidx.core.content.FileProvider.getUriForFile(this,packageName+".wavepilot.update",file)
              startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW)
                .setDataAndType(uri,"application/vnd.android.package-archive")
                .addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION))
              done("已打开系统安装程序",true)
            }
          } catch(_:Exception){updateWaiting=null;done("无法启动系统操作，请尝试仅保存安装包",false)}
        }
      } catch(_:Exception){done("安装包不可用或与当前应用不匹配，请重新下载",false)}
    }
  }

  private val notificationRequest=registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()){ _ -> }
  private fun offerNotifications(){
    if(android.os.Build.VERSION.SDK_INT<33 || checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)==android.content.pm.PackageManager.PERMISSION_GRANTED)return
    val prefs=getSharedPreferences("radio",android.content.Context.MODE_PRIVATE)
    if(prefs.getBoolean("notificationAsked",false))return
    runCatching {
      notificationRequest.launch(android.Manifest.permission.POST_NOTIFICATIONS)
      prefs.edit().putBoolean("notificationAsked",true).apply()
    }
  }
  private var reportWaiting:Pair<java.io.File,(Any,Boolean)->Unit>?=null
  private val reportPicker=registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()){ result ->
    val (source,done)=reportWaiting ?: return@registerForActivityResult
    reportWaiting=null
    val uri=result.data?.data
    if(result.resultCode!=android.app.Activity.RESULT_OK)done("cancelled",true)
    else if(uri==null)done("未收到文件保存地址",false)
    else treeIo.execute {
      try {
        val count=source.inputStream().use { input ->
          checkNotNull(contentResolver.openOutputStream(uri,"wt")).use { output ->
            input.copyTo(output)
          }
        }
        check(count>0 && count==source.length())
        val length=runCatching { contentResolver.openAssetFileDescriptor(uri,"r")?.use { it.length } }.getOrNull()
        check(length==null || length<0 || length==count)
        val doc=runCatching {contentResolver.query(uri,arrayOf(android.provider.OpenableColumns.DISPLAY_NAME),null,null,null)?.use {if(it.moveToFirst()) it.getString(0) else null}}.getOrNull()
        done(doc ?: uri.lastPathSegment ?: "所选文件夹",true)
      }catch(_:Exception){done("文件未完整保存，请检查剩余空间和目录权限",false)}
    }
  }
  private fun saveReport(req:org.json.JSONObject,done:(Any,Boolean)->Unit){
    val id=req.getString("transfer")
    val name=req.getString("name")
    require(id.matches(Regex("[0-9a-f]{32}")) && name.matches(Regex("WavePilot-(QSO-and-Talkspurts|system-logs)[.](csv|xls|xlsx|txt)")))
    val source=java.io.File(cacheDir,"WavePilotExports/$id.part")
    require(source.isFile && source.length()>0 && source.length()==req.getLong("size"))
    val mime=when(name.substringAfterLast('.')){
      "xlsx"->"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      "xls"->"application/vnd.ms-excel"
      "csv"->"text/csv"
      else->"text/plain"
    }
    runOnUiThread{
      if(reportWaiting!=null)done("请先完成上次导出",false)
      else try{
        reportWaiting=source to done
        reportPicker.launch(android.content.Intent(android.content.Intent.ACTION_CREATE_DOCUMENT)
          .addCategory(android.content.Intent.CATEGORY_OPENABLE).setType(mime).putExtra(android.content.Intent.EXTRA_TITLE,name))
      }catch(_:Exception){reportWaiting=null;done("无法打开系统文件选择器",false)}
    }
  }
