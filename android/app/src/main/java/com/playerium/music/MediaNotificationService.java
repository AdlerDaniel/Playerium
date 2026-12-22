package com.playerium.music;

import android.content.Intent;
import android.content.Context;
import android.app.PendingIntent;
import android.content.SharedPreferences;
import android.os.SystemClock;
import java.util.concurrent.atomic.AtomicReference;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import androidx.annotation.Nullable;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.common.PlaybackException;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;
import androidx.media3.session.CommandButton;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionResult;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;

/** Owns audio, queue, audio focus and lock-screen controls independently of Activity. */
@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
public class MediaNotificationService extends MediaSessionService {
    private static volatile MediaNotificationService instance;
    private static final SessionCommand SHUFFLE=new SessionCommand("playerium.SHUFFLE",android.os.Bundle.EMPTY);
    private static final SessionCommand REPEAT=new SessionCommand("playerium.REPEAT",android.os.Bundle.EMPTY);
    private static volatile String stateSnapshot = "{}";
    private static final AtomicReference<String> pendingQueue = new AtomicReference<>();
    static void warm(Context context) {
        if(instance==null)context.startService(new Intent(context,MediaNotificationService.class));
    }
    static void resumeIfSaved(Context context) {
        if("{}".equals(stateSnapshot)&&!context.getSharedPreferences("playerium_playback",MODE_PRIVATE).getString("queue","").isEmpty())
            context.startService(new Intent(context,MediaNotificationService.class));
    }
    public static void submitQueue(Context context, String queue) {
        pendingQueue.set(queue);
        MediaNotificationService service=instance;
        if(service!=null){service.handler.post(()->{String next=pendingQueue.getAndSet(null);if(next!=null)try{service.setQueue(new JSONObject(next));}catch(Exception error){service.error="Не удалось обновить очередь воспроизведения";}});return;}
        // Large libraries must not be serialized into Binder Intent extras.
        context.startService(new Intent(context, MediaNotificationService.class).setAction("playerium.SET_QUEUE"));
    }
    private ExoPlayer player;
    private PlaybackCrossfade crossfade;
    private TrackVolumeProcessor trackVolumeProcessor;
    private final AudioAttributes playbackAttributes = new AudioAttributes.Builder()
        .setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build();
    private final java.util.Random shuffleRandom=new java.security.SecureRandom();
    private MediaSession session;
    private final java.util.concurrent.ExecutorService artworkWorker=java.util.concurrent.Executors.newSingleThreadExecutor();
    private final java.util.Set<String> artworkLoading=new java.util.HashSet<>();
    static void artworkChanged(String id){
        MediaNotificationService service=instance;
        if(service!=null)service.handler.post(()->service.applyArtwork(id));
    }
    private String error;
    private SharedPreferences playbackPrefs;
    private volatile java.util.Map<String,Integer> selectionIndices=java.util.Collections.emptyMap();
    private long requestedStartAt;
    private String requestedStartId="";
    private long startLatencyMs=-1;
    static boolean selectTrack(String id,int index,boolean play,long position,long requestedAt){
        MediaNotificationService service=instance;
        if(service==null||pendingQueue.get()!=null||!java.util.Objects.equals(service.selectionIndices.get(id),index))return false;
        service.handler.post(()->{
            if(service.player==null||index>=service.player.getMediaItemCount()||!service.player.getMediaItemAt(index).mediaId.equals(id))return;
            service.requestedStartAt=requestedAt>0?requestedAt:System.currentTimeMillis();service.requestedStartId=id;service.startLatencyMs=-1;
            service.player.seekTo(index,position);if(service.player.getPlaybackState()==Player.STATE_IDLE)service.player.prepare();service.player.setPlayWhenReady(play);
        });return true;
    }
    private long lastSaved;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable publishState = new Runnable() {
        @Override public void run() {
            MainActivity activity = MainActivity.getInstance();
            JSONObject data = state();
            stateSnapshot = data.toString();
            if (activity != null && activity.isForeground()) activity.sendPlayerState(data);
            if (SystemClock.elapsedRealtime()-lastSaved>5000) savePlayback();
            error = null;
            handler.postDelayed(this, 500);
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        instance=this;
        playbackPrefs=getSharedPreferences("playerium_playback",MODE_PRIVATE);
        try{JSONArray history=new JSONArray(playbackPrefs.getString("smartShuffle","[]"));for(int i=0;i<history.length();i++)listened.add(history.getString(i));}catch(Exception ignored){}

        PlaybackCrossfade.Deck initial = createDeck();
        player = initial.player;
        trackVolumeProcessor = initial.gain;
        crossfade = new PlaybackCrossfade(player, handler, this::prepareNextDeck, this::promoteDeck);
        player.setAudioAttributes(playbackAttributes, true);
        player.addListener(playbackListener);
        PendingIntent activityIntent=PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP|Intent.FLAG_ACTIVITY_CLEAR_TOP),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        session = new MediaSession.Builder(this, player).setSessionActivity(activityIntent)
            .setCallback(new MediaSession.Callback() {
                @Override public MediaSession.ConnectionResult onConnect(MediaSession mediaSession,MediaSession.ControllerInfo controller){
                    MediaSession.ConnectionResult defaults=MediaSession.Callback.super.onConnect(mediaSession,controller);
                    return new MediaSession.ConnectionResult.AcceptedResultBuilder(mediaSession)
                        .setAvailableSessionCommands(defaults.availableSessionCommands.buildUpon().add(SHUFFLE).add(REPEAT).build())
                        .setAvailablePlayerCommands(defaults.availablePlayerCommands).build();
                }
                @Override public ListenableFuture<SessionResult> onCustomCommand(MediaSession mediaSession,MediaSession.ControllerInfo controller,SessionCommand command,android.os.Bundle args){
                    if(SHUFFLE.equals(command))setShuffle(!player.getShuffleModeEnabled());
                    else if(REPEAT.equals(command))player.setRepeatMode((player.getRepeatMode()+1)%3);
                    else return Futures.immediateFuture(new SessionResult(SessionResult.RESULT_ERROR_NOT_SUPPORTED));
                    return Futures.immediateFuture(new SessionResult(SessionResult.RESULT_SUCCESS));
                }
                @Override public ListenableFuture<MediaSession.MediaItemsWithStartPosition> onPlaybackResumption(MediaSession ignored,MediaSession.ControllerInfo controller) {
                    if(player.getMediaItemCount()==0)restorePlayback();
                    List<MediaItem> items=new ArrayList<>();
                    for(int i=0;i<player.getMediaItemCount();i++)items.add(player.getMediaItemAt(i));
                    if(items.isEmpty())return Futures.immediateFailedFuture(new IllegalStateException("Нет сохранённой очереди"));
                    return Futures.immediateFuture(new MediaSession.MediaItemsWithStartPosition(items,player.getCurrentMediaItemIndex(),Math.max(0,player.getCurrentPosition())));
                }
            }).build();
        // The JavaScript UI starts us directly; no MediaController connects on that path.
        // Register immediately so Media3 owns the notification and foreground lifecycle.
        addSession(session);
        updateMediaButtons();
        if(pendingQueue.get()==null)restorePlayback();
        handler.post(publishState);
    }

    private final Player.Listener playbackListener = new Player.Listener() {
            @Override public void onPlayerError(PlaybackException exception) {
                android.util.Log.e("PlayeriumPlayback",exception.getErrorCodeName(),exception);
                if(exception.errorCode==PlaybackException.ERROR_CODE_IO_NO_PERMISSION)error="Нет доступа к файлу. Выберите папку с музыкой ещё раз.";
                else if(exception.errorCode==PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND)error="Файл перемещён или удалён. Добавьте папку с его новым расположением.";
                else if(exception.errorCode>=3000&&exception.errorCode<5000)error="Не удалось прочитать аудиозапись. Файл повреждён или его формат не поддерживается.";
                else if(exception.errorCode>=5000&&exception.errorCode<6000)error="Не удалось запустить вывод звука. Попробуйте снова или смените аудиоустройство.";
                else error="Не удалось воспроизвести файл. Попробуйте выбрать его снова.";
                player.pause(); // An unreadable playlist must not create an endless retry loop.
            }
            @Override public void onMediaItemTransition(MediaItem item,int reason){applyTrackVolume();refreshArtwork();rememberPlaying();}
            @Override public void onIsPlayingChanged(boolean playing){if(playing){confirmHandoff();rememberPlaying();}}
            @Override public void onPositionDiscontinuity(Player.PositionInfo old,Player.PositionInfo next,int reason){crossfade.discontinuity(old,next,reason);}
            @Override public void onPlayWhenReadyChanged(boolean play,int reason){if(!play)crossfade.cancel();crossfade.wake();}
            @Override public void onPlaybackSuppressionReasonChanged(int reason){if(reason!=Player.PLAYBACK_SUPPRESSION_REASON_NONE)crossfade.cancel();crossfade.wake();}
            @Override public void onRepeatModeChanged(int mode){crossfade.cancel();crossfade.wake();}
            @Override public void onShuffleModeEnabledChanged(boolean enabled){crossfade.cancel();crossfade.wake();}
        @Override public void onEvents(Player current, Player.Events events) {
            if (current == player && !(events.size() == 1 && events.contains(Player.EVENT_VOLUME_CHANGED))) publishPlaybackChange();
        }
    };

    private void publishPlaybackChange() {
        updateMediaButtons();
        savePlayback();
        JSONObject data = state();
        stateSnapshot = data.toString();
        MainActivity activity = MainActivity.getInstance();
        if (activity != null && activity.isForeground()) activity.sendPlayerState(data);
    }

    private PlaybackCrossfade.Deck createDeck() {
        TrackVolumeProcessor gain = new TrackVolumeProcessor();
        androidx.media3.datasource.DataSource.Factory source = () -> new LocalAudioDataSource(this,
            new androidx.media3.datasource.DefaultDataSource.Factory(this).createDataSource());
        androidx.media3.exoplayer.DefaultLoadControl loadControl = new androidx.media3.exoplayer.DefaultLoadControl.Builder()
            .setBufferDurationsMs(5000, 20000, 150, 300).setPrioritizeTimeOverSizeThresholds(true).build();
        ExoPlayer deck = new ExoPlayer.Builder(this, renderers(gain)).setLoadControl(loadControl)
            .setMediaSourceFactory(new androidx.media3.exoplayer.source.DefaultMediaSourceFactory(source)).build();
        deck.setAudioAttributes(playbackAttributes, false);
        deck.setHandleAudioBecomingNoisy(true);
        deck.setWakeMode(C.WAKE_MODE_LOCAL);
        deck.addAnalyticsListener(new androidx.media3.exoplayer.analytics.AnalyticsListener() {
            @Override public void onAudioPositionAdvancing(EventTime time, long playoutStartSystemTimeMs) {
                if (deck != player || requestedStartAt <= 0 || startLatencyMs >= 0 || time.timeline.isEmpty()) return;
                String id = time.timeline.getWindow(time.windowIndex, new androidx.media3.common.Timeline.Window()).mediaItem.mediaId;
                if (requestedStartId.equals(id)) {
                    startLatencyMs = Math.max(0, playoutStartSystemTimeMs - requestedStartAt);
                    android.util.Log.i("PlayeriumStart", "audioMs=" + startLatencyMs + " queue=" + deck.getMediaItemCount());
                }
            }
        });
        return new PlaybackCrossfade.Deck(deck, gain);
    }

    private PlaybackCrossfade.Deck prepareNextDeck(int index) {
        List<MediaItem> items = new ArrayList<>();
        for (int item = 0; item < player.getMediaItemCount(); item++) items.add(player.getMediaItemAt(item));
        PlaybackCrossfade.Deck next = createDeck();
        try {
            next.gain.setGain(trackGain(items.get(index)));
            next.player.setVolume(0);
            next.player.setMediaItems(items, index, 0);
            next.player.setRepeatMode(player.getRepeatMode());
            if (player.getShuffleModeEnabled()) {
                JSONArray order = playbackOrder();
                int[] indices = new int[order.length()];
                for (int position = 0; position < indices.length; position++) indices[position] = order.optInt(position);
                next.player.setShuffleOrder(new androidx.media3.exoplayer.source.ShuffleOrder.DefaultShuffleOrder(indices, shuffleRandom.nextLong()));
                next.player.setShuffleModeEnabled(true);
            }
            next.player.prepare();
            return next;
        } catch (RuntimeException error) {
            next.player.release();
            throw error;
        }
    }

    // A separate muted decoder follows the source only while Connect is open.
    // It never owns the session, requests audio focus or writes listening history.
    private PlaybackCrossfade.Deck standby;
    private final Runnable expireStandby=this::clearStandby;
    private void clearStandby(){
        handler.removeCallbacks(expireStandby);
        PlaybackCrossfade.Deck old=standby;
        standby=null;
        if(old!=null)old.player.release();
    }
    static void prepareStandby(JSONObject data){
        MediaNotificationService service=instance;
        if(service==null)return;
        try{service.followSource(data);}catch(Exception e){service.clearStandby();}
    }
    private void followSource(JSONObject data) throws Exception {
        if(player.getPlayWhenReady()||!data.has("uri")){clearStandby();return;}
        long position=data.getLong("position");
        MediaItem.Builder builder=new MediaItem.Builder().setMediaId(data.getString("id")).setUri(data.getString("uri"));
        long start=data.optLong("trimStart"),end=data.optLong("trimEnd");
        if(end-start>=10)builder.setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder()
            .setStartPositionMs(start).setEndPositionMs(end).build());
        MediaItem item=builder.build();
        if(standby==null||!item.equals(standby.player.getCurrentMediaItem())){
            clearStandby();
            standby=createDeck();
            standby.player.setVolume(0);
            standby.player.setMediaItem(item,position);
            standby.player.prepare();
            standby.player.play();
        }else if(standby.player.isPlaying()&&Math.abs(standby.player.getCurrentPosition()-position)>100){
            standby.player.seekTo(position);
        }
        handler.removeCallbacks(expireStandby);
        handler.postDelayed(expireStandby,3500);
    }
    private boolean takeStandby(JSONObject data,List<MediaItem> items,int index){
        if(standby==null)return false;
        MediaItem current=standby.player.getCurrentMediaItem(),target=items.get(index);
        if(data.optJSONObject("ack")==null||!data.optBoolean("play")||!standby.player.isPlaying()||
           current==null||!current.mediaId.equals(target.mediaId)||
           !java.util.Objects.equals(current.localConfiguration,target.localConfiguration)||
           !current.clippingConfiguration.equals(target.clippingConfiguration)||
           Math.abs(standby.player.getCurrentPosition()-data.optLong("position"))>175){
            clearStandby();return false;
        }
        PlaybackCrossfade.Deck next=standby;
        standby=null;handler.removeCallbacks(expireStandby);
        next.gain.setGain(trackGain(target));
        // Keep the active media source and its advancing clock intact.
        next.player.replaceMediaItem(0,target);
        if(index>0)next.player.addMediaItems(0,items.subList(0,index));
        if(index+1<items.size())next.player.addMediaItems(items.subList(index+1,items.size()));
        crossfade.release();
        crossfade=new PlaybackCrossfade(next.player,handler,this::prepareNextDeck,this::promoteDeck);
        crossfade.setVolume(1); // Output volume belongs to STREAM_MUSIC.
        handoffAck.set(data.optJSONObject("ack"));
        promoteDeck(next);
        rememberPlaying();
        return true;
    }

    private void promoteDeck(PlaybackCrossfade.Deck next) {
        ExoPlayer previous = player;
        previous.removeListener(playbackListener);
        previous.setVolume(0);
        previous.setAudioAttributes(playbackAttributes, false);
        player = next.player;
        trackVolumeProcessor = next.gain;
        player.setAudioAttributes(playbackAttributes, true);
        confirmHandoff();
        session.setPlayer(player);
        player.addListener(playbackListener);
        previous.release();
        refreshArtwork();
        publishPlaybackChange();
    }

    private androidx.media3.exoplayer.DefaultRenderersFactory renderers(TrackVolumeProcessor processor){
        return new androidx.media3.exoplayer.DefaultRenderersFactory(this){
            @Override protected androidx.media3.exoplayer.audio.AudioSink buildAudioSink(Context context,boolean floatOutput,boolean playbackParams){
                androidx.media3.exoplayer.audio.AudioSink sink=new androidx.media3.exoplayer.audio.DefaultAudioSink.Builder(context).setEnableFloatOutput(false).setEnableAudioTrackPlaybackParams(playbackParams).setAudioProcessors(new androidx.media3.common.audio.AudioProcessor[]{processor}).build();
                return new HandoffAudioSink(sink,started->{
                    JSONObject ack=handoffAck.get();
                    if(ack==null||trackVolumeProcessor!=processor||started<requestedStartAt||started-requestedStartAt>10000)return;
                    if(handoffAck.compareAndSet(ack,null))sendStarted(ack);
                });
            }
        };
    }

    @Nullable @Override public MediaSession onGetSession(MediaSession.ControllerInfo controller) { return session; }

    @Override public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        int result = super.onStartCommand(intent, flags, startId);
        if (intent != null) {
            try {
                if ("playerium.SET_QUEUE".equals(intent.getAction())) {
                    String queue = pendingQueue.getAndSet(null);
                    if (queue != null) setQueue(new JSONObject(queue));
                }
                if (intent.hasExtra("command")) command(intent.getStringExtra("command"), intent.getDoubleExtra("value", 0));
            } catch (Exception e) { error = "Не удалось обновить очередь воспроизведения"; }
        }
        return player.getPlayWhenReady()&&player.getMediaItemCount()>0?START_STICKY:result;
    }

    private final AtomicReference<JSONObject> handoffAck=new AtomicReference<>();
    private void confirmHandoff(){
        if(handoffAck.get()==null||!player.isPlaying()||player.getCurrentMediaItem()==null)return;
        JSONObject ack=handoffAck.getAndSet(null);
        if(ack==null)return;
        if(!player.getCurrentMediaItem().mediaId.equals(requestedStartId)||System.currentTimeMillis()-requestedStartAt>10000)return;
        sendStarted(ack);
    }
    private void sendStarted(JSONObject ack){
        MainActivity activity=MainActivity.getInstance();
        if(activity!=null)activity.confirmHandoff(ack);
    }
    private void setQueue(JSONObject data) throws Exception {
        handoffAck.set(null);
        crossfade.cancel();
        JSONArray tracks = data.getJSONArray("tracks");
        int selectedIndex=Math.max(0,Math.min(tracks.length()-1,data.optInt("index")));
        if(data.optBoolean("play")&&data.optBoolean("reset")){requestedStartAt=data.optLong("requestedAt",System.currentTimeMillis());if(requestedStartAt<=0)requestedStartAt=System.currentTimeMillis();startLatencyMs=-1;}
        List<MediaItem> items = new ArrayList<>();
        java.util.Map<String,Integer> indices=new java.util.HashMap<>();
        for (int i = 0; i < tracks.length(); i++) {
            JSONObject t = tracks.getJSONObject(i);
            Uri uri = Uri.parse(t.getString("uri"));
            android.os.Bundle extras=new android.os.Bundle();extras.putFloat("trackVolume",TrackVolumeProcessor.bounded(t.optDouble("trackVolume",1)));extras.putString("queueOrigin","manual".equals(t.optString("queueOrigin"))?"manual":"collection");extras.putString("queueEntry",t.optString("queueEntry").substring(0,Math.min(160,t.optString("queueEntry").length())));
            MediaMetadata metadata = PlaybackArtwork.metadata(this,t.getString("id"),new MediaMetadata.Builder().setTitle(t.optString("title"))
                .setArtist(t.optString("artist")).setAlbumTitle(t.optString("album")).setExtras(extras),i==selectedIndex).build();
            MediaItem.Builder item=new MediaItem.Builder().setMediaId(t.getString("id")).setUri(uri).setMediaMetadata(metadata);
            long start=Math.max(0,t.optLong("trimStart")),end=t.optLong("trimEnd");
            if(end>start&&end-start>=10)item.setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder().setStartPositionMs(start).setEndPositionMs(end).build());
            items.add(item.build());
            indices.put(t.getString("id"),i);
        }
        selectionIndices=java.util.Collections.unmodifiableMap(indices);
        if (items.isEmpty()) { player.stop(); player.clearMediaItems(); stopSelf(); return; }
        boolean play = data.optBoolean("play");
        String currentId = player.getCurrentMediaItem() == null ? "" : player.getCurrentMediaItem().mediaId;
        int index = selectedIndex;
        if(data.optBoolean("play")&&data.optBoolean("reset"))requestedStartId=items.get(index).mediaId;
        MediaItem current = player.getCurrentMediaItem();
        boolean preserve = !data.optBoolean("reset") && current != null
            && items.get(index).mediaId.equals(currentId)
            && java.util.Objects.equals(items.get(index).localConfiguration, current.localConfiguration)
            && items.get(index).clippingConfiguration.equals(current.clippingConfiguration);
        boolean sameQueue=items.size()==player.getMediaItemCount();
        for(int i=0;sameQueue&&i<items.size();i++){MediaItem before=player.getMediaItemAt(i),after=items.get(i);sameQueue=before.mediaId.equals(after.mediaId)&&trackGain(before)==trackGain(after)&&java.util.Objects.equals(before.mediaMetadata.albumTitle,after.mediaMetadata.albumTitle)&&java.util.Objects.equals(before.localConfiguration,after.localConfiguration)&&java.util.Objects.equals(before.mediaMetadata.title,after.mediaMetadata.title)&&java.util.Objects.equals(before.mediaMetadata.artist,after.mediaMetadata.artist)&&java.util.Objects.equals(before.mediaMetadata.extras==null?"collection":before.mediaMetadata.extras.getString("queueOrigin","collection"),after.mediaMetadata.extras.getString("queueOrigin","collection"))&&java.util.Objects.equals(before.mediaMetadata.extras==null?"":before.mediaMetadata.extras.getString("queueEntry",""),after.mediaMetadata.extras.getString("queueEntry",""));}
         if(sameQueue&&current!=null&&!items.get(index).clippingConfiguration.equals(current.clippingConfiguration))sameQueue=false;
         for(int i=0;sameQueue&&i<items.size();i++)sameQueue=items.get(i).clippingConfiguration.equals(player.getMediaItemAt(i).clippingConfiguration);
         if(data.optBoolean("reset")&&data.optBoolean("play")&&!player.getPlayWhenReady()){
             handoffAck.set(data.optJSONObject("ack"));
         }
         if(takeStandby(data,items,index)){
            // Already playing at the source position. No seek or decoder restart.
         }else if(sameQueue){
            // A song selection in the existing queue reuses prepared media sources.
            if(data.optBoolean("reset")||index!=player.getCurrentMediaItemIndex()||data.has("position"))
                player.seekTo(index,data.has("position")?Math.max(0,data.optLong("position")):0);
            if(player.getPlaybackState()==Player.STATE_IDLE)player.prepare();
            player.setPlayWhenReady(play);
        } else if (preserve) {
            // Keep the active media source and its position; edit only its neighbours.
            int oldIndex = player.getCurrentMediaItemIndex();
            player.removeMediaItems(oldIndex + 1, player.getMediaItemCount());
            player.removeMediaItems(0, oldIndex);
            player.addMediaItems(0, items.subList(0, index));
            player.addMediaItems(items.subList(index + 1, items.size()));
            player.replaceMediaItem(index, items.get(index));
        } else {
            long position=data.has("position")?Math.max(0,data.optLong("position")):retainedPosition(data.optBoolean("reset"),currentId,items.get(index).mediaId,player.getCurrentPosition());
            if(!data.has("position")&&!data.optBoolean("reset")&&current!=null&&currentId.equals(items.get(index).mediaId)){
                MediaItem.ClippingConfiguration range=items.get(index).clippingConfiguration;
                position=Math.max(0,position+current.clippingConfiguration.startPositionMs-range.startPositionMs);
                if(range.endPositionMs!=C.TIME_END_OF_SOURCE&&position>=range.endPositionMs-range.startPositionMs)position=0;
            }
            player.setMediaItems(items, index, position);
            player.prepare();
            player.setPlayWhenReady(play);
        }
        player.setRepeatMode("one".equals(data.optString("repeat")) ? Player.REPEAT_MODE_ONE : "all".equals(data.optString("repeat")) ? Player.REPEAT_MODE_ALL : Player.REPEAT_MODE_OFF);
        crossfade.setVolume(1); // Output volume belongs to STREAM_MUSIC.
        crossfade.configure(data.optInt("crossfade"));
        boolean suppliedValid=false;
        JSONArray suppliedOrder=data.optJSONArray("playbackOrder");
        if(suppliedOrder!=null&&suppliedOrder.length()==player.getMediaItemCount()){
            int[] order=new int[suppliedOrder.length()];boolean[] seen=new boolean[order.length];boolean valid=true;
            for(int i=0;i<order.length;i++){int entry=suppliedOrder.optInt(i,-1);if(entry<0||entry>=order.length||seen[entry]){valid=false;break;}seen[entry]=true;order[i]=entry;}
            if(valid){player.setShuffleOrder(new androidx.media3.exoplayer.source.ShuffleOrder.DefaultShuffleOrder(order,shuffleRandom.nextLong()));suppliedValid=true;}
        }
        boolean shuffle=data.optBoolean("shuffle");
        if(!suppliedValid&&shuffle&&(!player.getShuffleModeEnabled()||(!sameQueue&&!preserve)))freshShuffle();
        player.setShuffleModeEnabled(shuffle);
        if(data.optBoolean("play")&&data.optBoolean("reset")){
            confirmHandoff();
        }
        applyTrackVolume();refreshArtwork();
        savePlayback();
    }

    private static float trackGain(MediaItem item){return item==null||item.mediaMetadata.extras==null?1f:TrackVolumeProcessor.bounded(item.mediaMetadata.extras.getFloat("trackVolume",1f));}
    private void applyTrackVolume(){trackVolumeProcessor.setGain(trackGain(player.getCurrentMediaItem()));}

    private void restorePlayback() {
        try {
            String saved=playbackPrefs.getString("queue","");
            if(!saved.isEmpty())setQueue(new JSONObject(saved));
        }catch(Exception ignored){playbackPrefs.edit().remove("queue").apply();}
    }
    private void refreshArtwork(){
        MediaItem item=player.getCurrentMediaItem();if(item==null||item.localConfiguration==null)return;
        if(PlaybackArtwork.find(this,item.mediaId)!=null){applyArtwork(item.mediaId);return;}
        artworkWorker.submit(()->{
            if(PlaybackArtwork.embedded(this,item.mediaId,item.localConfiguration.uri)!=null)
                handler.post(()->applyArtwork(item.mediaId));
        });
    }
    private void applyArtwork(String id){
        if(instance!=this||player==null)return;
        Uri artwork=PlaybackArtwork.find(this,id);if(artwork==null)return;
        String request=id+"\n"+artwork;if(!artworkLoading.add(request))return;
        artworkWorker.submit(()->{
            byte[] bytes=PlaybackArtwork.read(this,id,artwork);
            handler.post(()->{
                artworkLoading.remove(request);
                if(instance!=this||player==null||bytes==null||!artwork.equals(PlaybackArtwork.find(this,id)))return;
                installArtwork(id,bytes);
            });
        });
    }
    private void installArtwork(String id,byte[] bytes){
        for(int index=0;index<player.getMediaItemCount();index++){
            MediaItem item=player.getMediaItemAt(index);
            if(item.mediaId.equals(id)&&(item.mediaMetadata.artworkUri!=null||!java.util.Arrays.equals(bytes,item.mediaMetadata.artworkData)))
                player.replaceMediaItem(index,item.buildUpon().setMediaMetadata(item.mediaMetadata.buildUpon().setArtworkUri(null).setArtworkData(bytes,MediaMetadata.PICTURE_TYPE_FRONT_COVER).build()).build());
        }
    }

    private void updateMediaButtons(){
        if(session==null)return;
        session.setCustomLayout(java.util.Arrays.asList(
            new CommandButton.Builder().setDisplayName(player.getShuffleModeEnabled()?"Выключить перемешивание":"Перемешать")
                .setIconResId(R.drawable.ic_media_shuffle).setSessionCommand(SHUFFLE).build(),
            new CommandButton.Builder().setDisplayName(player.getRepeatMode()==Player.REPEAT_MODE_ONE?"Повторять трек":player.getRepeatMode()==Player.REPEAT_MODE_ALL?"Повторять очередь":"Повтор выключен")
                .setIconResId(R.drawable.ic_media_repeat).setSessionCommand(REPEAT).build()));
    }

    private void savePlayback() {
        if(player==null||playbackPrefs==null)return;
        try {
            if(player.getMediaItemCount()==0){playbackPrefs.edit().remove("queue").apply();return;}
            JSONArray tracks=new JSONArray();
            for(int i=0;i<player.getMediaItemCount();i++){
                MediaItem item=player.getMediaItemAt(i);if(item.localConfiguration==null)continue;
                tracks.put(new JSONObject().put("id",item.mediaId).put("uri",item.localConfiguration.uri.toString())
                    .put("title",String.valueOf(item.mediaMetadata.title==null?"":item.mediaMetadata.title))
                    .put("artist",String.valueOf(item.mediaMetadata.artist==null?"":item.mediaMetadata.artist)).put("album",String.valueOf(item.mediaMetadata.albumTitle==null?"":item.mediaMetadata.albumTitle)).put("trackVolume",trackGain(item)).put("queueOrigin",item.mediaMetadata.extras==null?"collection":item.mediaMetadata.extras.getString("queueOrigin","collection")).put("queueEntry",item.mediaMetadata.extras==null?"":item.mediaMetadata.extras.getString("queueEntry",""))
                     .put("trimStart",item.clippingConfiguration.startPositionMs).put("trimEnd",item.clippingConfiguration.endPositionMs));
            }
            JSONObject data=new JSONObject().put("tracks",tracks).put("index",player.getCurrentMediaItemIndex())
                .put("play",player.getPlayWhenReady()).put("position",Math.max(0,player.getCurrentPosition()))
                 .put("volume",crossfade.volume()).put("crossfade",crossfade.seconds()).put("shuffle",player.getShuffleModeEnabled()).put("repeat",player.getRepeatMode()==Player.REPEAT_MODE_ONE?"one":player.getRepeatMode()==Player.REPEAT_MODE_ALL?"all":"off");
            if(player.getShuffleModeEnabled())data.put("playbackOrder",playbackOrder());
            playbackPrefs.edit().putString("queue",data.toString()).apply();lastSaved=SystemClock.elapsedRealtime();
        }catch(Exception ignored){}
    }

    static long retainedPosition(boolean reset,String currentId,String nextId,long position) {
        return !reset&&!currentId.isEmpty()&&currentId.equals(nextId)?Math.max(0,position):0;
    }

    private final java.util.LinkedList<String> listened=new java.util.LinkedList<>();
    private void rememberPlaying(){
        if(player==null||!player.isPlaying()||player.getCurrentMediaItem()==null)return;
        String id=player.getCurrentMediaItem().mediaId;
        if(id.equals(listened.peekFirst()))return;
        listened.remove(id);listened.addFirst(id);
        if(listened.size()>500)listened.removeLast();
        playbackPrefs.edit().putString("smartShuffle",new JSONArray(listened).toString()).apply();
    }
    private void freshShuffle(){
        String[] keys=new String[player.getMediaItemCount()];
        for(int i=0;i<keys.length;i++)keys[i]=player.getMediaItemAt(i).mediaId;
        int[] order=PlaybackShuffle.smart(keys,player.getCurrentMediaItemIndex(),shuffleRandom,listened);
        player.setShuffleOrder(new androidx.media3.exoplayer.source.ShuffleOrder.DefaultShuffleOrder(order,shuffleRandom.nextLong()));
    }
    private void setShuffle(boolean enabled){
        // A repeated status/queue update must not change the next song. A new
        // off -> on gesture deliberately creates a fresh permutation.
        if(enabled&&!player.getShuffleModeEnabled())freshShuffle();
        player.setShuffleModeEnabled(enabled);
    }

    private void command(String command, double value) {
        switch (command) {
            case "play": player.play(); break;
            case "pause": player.pause(); break;
            case "stop": player.stop(); player.clearMediaItems(); stopSelf(); break;
            case "seek": crossfade.cancel();player.seekTo(Math.max(0, (long)value)); break;
            case "volume": break; // Legacy command. Restoring a queue must never change system volume.
            case "crossfade": crossfade.configure((int)value);savePlayback();break;
            case "trackVolume": trackVolumeProcessor.setGain(value); break;
            case "repeat": player.setRepeatMode((int)value); break;
            case "shuffle": setShuffle(value!=0); break;
            case "next":
                crossfade.cancel();
                int next=player.getNextMediaItemIndex();if(next==C.INDEX_UNSET)player.pause();else player.seekTo(next,0);break;
            case "previous":
                crossfade.cancel();
                int previous=player.getPreviousMediaItemIndex();
                if(player.getCurrentPosition()>3000||previous==C.INDEX_UNSET)player.seekTo(0);else player.seekTo(previous,0);break;
        }
    }

    private JSONArray playbackOrder(){
        JSONArray order=new JSONArray();androidx.media3.common.Timeline timeline=player.getCurrentTimeline();
        int index=timeline.getFirstWindowIndex(player.getShuffleModeEnabled());
        while(index!=C.INDEX_UNSET&&order.length()<player.getMediaItemCount()){
            order.put(index);index=timeline.getNextWindowIndex(index,Player.REPEAT_MODE_OFF,player.getShuffleModeEnabled());
        }
        return order;
    }
    private JSONObject state() {
        JSONObject data = new JSONObject();
        try {
            data.put("id", player.getCurrentMediaItem() == null ? "" : player.getCurrentMediaItem().mediaId);
            JSONArray queue = new JSONArray();
            JSONArray tracks = new JSONArray();
            for (int i = 0; i < player.getMediaItemCount(); i++) {
                MediaItem item = player.getMediaItemAt(i);
                queue.put(item.mediaId);
                JSONObject track = new JSONObject();
                track.put("id",item.mediaId);
                track.put("uri", item.localConfiguration == null ? "" : item.localConfiguration.uri.toString());
                track.put("title", item.mediaMetadata.title == null ? "" : item.mediaMetadata.title.toString());
                track.put("artist", item.mediaMetadata.artist == null ? "" : item.mediaMetadata.artist.toString());
                track.put("album",item.mediaMetadata.albumTitle==null?"":item.mediaMetadata.albumTitle.toString());track.put("trackVolume",trackGain(item));
                track.put("queueOrigin",item.mediaMetadata.extras==null?"collection":item.mediaMetadata.extras.getString("queueOrigin","collection"));track.put("queueEntry",item.mediaMetadata.extras==null?"":item.mediaMetadata.extras.getString("queueEntry",""));
                track.put("trimStart",item.clippingConfiguration.startPositionMs).put("trimEnd",item.clippingConfiguration.endPositionMs);
                tracks.put(track);
            }
            data.put("queue", queue);
            data.put("playbackOrder",playbackOrder());
            data.put("tracks", tracks);
            data.put("index", player.getCurrentMediaItemIndex());
            data.put("repeat", player.getRepeatMode());
            data.put("shuffle",player.getShuffleModeEnabled());
            data.put("playing", player.isPlaying()); data.put("position", player.getCurrentPosition());
            data.put("duration", Math.max(0, player.getDuration()));data.put("volume",MainActivity.mediaVolume((android.media.AudioManager)getSystemService(AUDIO_SERVICE)));
            data.put("sampleTime",System.currentTimeMillis());
            if(startLatencyMs>=0)data.put("startLatencyMs",startLatencyMs);
            if (error != null) data.put("error", error);
        } catch (Exception ignored) {}
        return data;
    }

    public static String currentState() { return stateSnapshot; }

    @Override public void onTaskRemoved(Intent rootIntent) {
        savePlayback();
        if (!player.getPlayWhenReady() || player.getMediaItemCount() == 0) stopSelf();
    }
    @Override public void onDestroy() {
        savePlayback();
        handler.removeCallbacksAndMessages(null);
        artworkWorker.shutdownNow();if(instance==this)instance=null;
        clearStandby();crossfade.release();session.release(); player.release(); stateSnapshot = "{}";
        super.onDestroy();
    }
}
