
// Own the foreground notification and the background speaker for an active radio link.
// Never opens a microphone. No restart after the user removes the task.
@androidx.annotation.Keep
class WavePilotRadioService : android.app.Service() {
  private var wake:android.os.PowerManager.WakeLock?=null
  private val channel="wavepilot.playback"
  override fun onBind(intent:android.content.Intent?):android.os.IBinder?=null
  override fun onCreate(){
    super.onCreate()
    val manager=getSystemService(android.app.NotificationManager::class.java)
    val builder=if(android.os.Build.VERSION.SDK_INT>=26){
      manager.createNotificationChannel(android.app.NotificationChannel(channel,"电台接收",android.app.NotificationManager.IMPORTANCE_LOW))
      android.app.Notification.Builder(this,channel)
    }else android.app.Notification.Builder(this)
    val open=android.content.Intent(this,MainActivity::class.java)
      .addFlags(android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP or android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP)
    val back=android.app.PendingIntent.getActivity(this,875,open,android.app.PendingIntent.FLAG_IMMUTABLE or android.app.PendingIntent.FLAG_UPDATE_CURRENT)
    val info=builder.setSmallIcon(applicationInfo.icon).setOngoing(true).setContentIntent(back)
      .setContentTitle("频航 WavePilot").setContentText("电台接收服务 · 点按返回控制台").setShowWhen(false)
      .setCategory(android.app.Notification.CATEGORY_SERVICE).build()
    try{
      if(android.os.Build.VERSION.SDK_INT>=29)startForeground(875,info,android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
      else startForeground(875,info)
      wake=getSystemService(android.os.PowerManager::class.java).newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK,"WavePilot:radio").also {
        it.setReferenceCounted(false)
        it.acquire()
      }
      running=true
    }catch(e:Exception){
      android.util.Log.e("WavePilot","Cannot start radio service",e)
      stopSelf()
    }
  }
  override fun onStartCommand(intent:android.content.Intent?,flags:Int,startId:Int):Int=START_NOT_STICKY
  override fun onDestroy(){
    running=false
    releaseOutput()
    wake?.let{if(it.isHeld)it.release()}
    wake=null
    super.onDestroy()
  }
  companion object {
    @Volatile var running=false
    @Volatile var volume=1.0
    // Keep one output across screen transitions. Never block the UDP / decoder thread.
    private class Output {
      val queue=java.util.concurrent.ArrayBlockingQueue<ShortArray>(12)
      @Volatile var stopped=false
      private val thread=Thread({playLoop()},"WavePilot-speaker")
      fun start(){thread.start()}
      fun stop(){stopped=true;queue.clear();thread.interrupt()}
      private fun playLoop(){
        var device:android.media.AudioTrack?=null
        try {
          android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_AUDIO)
          val audio=android.media.AudioTrack.Builder()
            .setAudioAttributes(android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_MEDIA)
              .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(android.media.AudioFormat.Builder().setSampleRate(8000)
              .setChannelMask(android.media.AudioFormat.CHANNEL_OUT_MONO).setEncoding(android.media.AudioFormat.ENCODING_PCM_16BIT).build())
            .setBufferSizeInBytes(maxOf(android.media.AudioTrack.getMinBufferSize(8000,android.media.AudioFormat.CHANNEL_OUT_MONO,
              android.media.AudioFormat.ENCODING_PCM_16BIT),3840))
            .setTransferMode(android.media.AudioTrack.MODE_STREAM).build()
          device=audio
          var prefill=true
          var underruns=0
          var target=3
          while(!stopped){
            val packet=if(prefill)queue.take() else queue.poll(160,java.util.concurrent.TimeUnit.MILLISECONDS)
            if(packet==null){prefill=true;continue}
            if(prefill){
              // Three 60 ms bursts by default. Flush a short call even if it ends early.
              val deadline=android.os.SystemClock.elapsedRealtime()+60L*target
              while(!stopped && queue.size<target-1 && android.os.SystemClock.elapsedRealtime()<deadline)Thread.sleep(5)
              if(stopped)break
              if(audio.playState!=android.media.AudioTrack.PLAYSTATE_PLAYING)audio.play()
              prefill=false
            }
            val gain=volume
            for(i in packet.indices)packet[i]=(Math.tanh(packet[i]*gain/16384.0)*32767.0).toInt().toShort()
            var offset=0
            while(offset<packet.size && !stopped){
              val n=audio.write(packet,offset,packet.size-offset,android.media.AudioTrack.WRITE_BLOCKING)
              if(n<=0)throw IllegalStateException("AudioTrack.write $n")
              offset+=n
            }
            if(audio.underrunCount>underruns){
              underruns=audio.underrunCount
              target=minOf(5,target+1)
            }
          }
        }catch(_:InterruptedException){
          // Disconnect or stop.
        }catch(e:Exception){
          failUntil=android.os.SystemClock.elapsedRealtime()+15000L
          android.util.Log.w("WavePilot","Native audio unavailable",e)
        }finally{
          stopped=true
          runCatching {device?.pause();device?.flush()}
          runCatching {device?.release()}
        }
      }
    }
    @Volatile private var failUntil=0L
    private var output:Output?=null
    @Synchronized fun releaseOutput(){
      output?.stop()
      output=null
    }
    @JvmStatic @androidx.annotation.Keep @Synchronized
    fun playRadioBackground(samples:ShortArray):Boolean{
      if(!running || android.os.SystemClock.elapsedRealtime()<failUntil)return false
      if(volume<=0)return true
      val sink=output?.takeUnless{it.stopped} ?: Output().also{output=it;it.start()}
      if(!sink.queue.offer(samples)){
        sink.queue.poll()
        sink.queue.offer(samples)
      }
      return true
    }
  }
}
