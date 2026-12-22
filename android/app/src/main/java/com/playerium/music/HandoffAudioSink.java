package com.playerium.music;

import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.ForwardingAudioSink;

// ExoPlayer normally posts this signal onto the UI thread. The peer can stop
// as soon as the output clock advances, even during heavy notification work.
@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
final class HandoffAudioSink extends ForwardingAudioSink {
    interface Started { void accept(long startMs); }
    private final Started started;

    HandoffAudioSink(AudioSink sink, Started started) {
        super(sink);
        this.started = started;
    }

    @Override public void setListener(Listener next) {
        super.setListener(new Listener() {
            @Override public void onPositionAdvancing(long ms) {
                next.onPositionAdvancing(ms);
                started.accept(ms);
            }
            @Override public void onPositionDiscontinuity(){next.onPositionDiscontinuity();}
            @Override public void onUnderrun(int n,long ms,long elapsed){next.onUnderrun(n,ms,elapsed);}
            @Override public void onSkipSilenceEnabledChanged(boolean b){next.onSkipSilenceEnabledChanged(b);}
            @Override public void onOffloadBufferEmptying(){next.onOffloadBufferEmptying();}
            @Override public void onOffloadBufferFull(){next.onOffloadBufferFull();}
            @Override public void onAudioSinkError(Exception e){next.onAudioSinkError(e);}
            @Override public void onAudioCapabilitiesChanged(){next.onAudioCapabilitiesChanged();}
            @Override public void onAudioTrackInitialized(AudioTrackConfig c){next.onAudioTrackInitialized(c);}
            @Override public void onAudioTrackReleased(AudioTrackConfig c){next.onAudioTrackReleased(c);}
            @Override public void onSilenceSkipped(){next.onSilenceSkipped();}
        });
    }
}
