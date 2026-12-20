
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
    @Volatile var background=false
    @Volatile var volume=1.0
    private var track:android.media.AudioTrack?=null
    @Synchronized fun releaseOutput(){
      val old=track
      track=null
      runCatching { old?.pause();old?.flush() }
      runCatching { old?.release() }
    }
    @JvmStatic @androidx.annotation.Keep @Synchronized
    fun playRadioBackground(samples:ShortArray):Boolean{
      if(!running || !background)return false
      val gain=volume
      if(gain<=0)return true
      return try {
        val audio=track ?: android.media.AudioTrack.Builder()
          .setAudioAttributes(android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_MEDIA)
            .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH).build())
          .setAudioFormat(android.media.AudioFormat.Builder().setSampleRate(8000)
            .setChannelMask(android.media.AudioFormat.CHANNEL_OUT_MONO).setEncoding(android.media.AudioFormat.ENCODING_PCM_16BIT).build())
          .setBufferSizeInBytes(maxOf(android.media.AudioTrack.getMinBufferSize(8000,android.media.AudioFormat.CHANNEL_OUT_MONO,
            android.media.AudioFormat.ENCODING_PCM_16BIT),5760))
          .setTransferMode(android.media.AudioTrack.MODE_STREAM).build().also {track=it;it.play()}
        for(i in samples.indices)samples[i]=(Math.tanh(samples[i]*gain*2.0/32768.0)*32767.0).toInt().toShort()
        val n=audio.write(samples,0,samples.size,android.media.AudioTrack.WRITE_NON_BLOCKING)
        if(n<0)releaseOutput()
        n>=0
      }catch(_:Exception){releaseOutput();false}
    }
  }
}
