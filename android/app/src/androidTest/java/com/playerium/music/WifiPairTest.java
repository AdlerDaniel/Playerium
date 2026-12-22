package com.playerium.music;

import android.content.*;
import android.webkit.WebView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.*;
import org.junit.runner.RunWith;
import org.json.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

// Only run against an isolated emulator with the matching desktop fixture.
@RunWith(AndroidJUnit4.class)
public class WifiPairTest {
    private final android.app.Instrumentation inst=InstrumentationRegistry.getInstrumentation();
    private WebView web;
    private String js(String code)throws Exception{
        CountDownLatch done=new CountDownLatch(1);
        AtomicReference<String> result=new AtomicReference<>();
        inst.runOnMainSync(()->web.evaluateJavascript(code,v->{result.set(v);done.countDown();}));
        assertTrue(done.await(160,TimeUnit.SECONDS));
        return result.get();
    }
    private void waitFor(String expr)throws Exception{
        for(int i=0;i<200;i++){if("true".equals(js("!!("+expr+")")))return;Thread.sleep(750);}
        fail(expr+" "+js("window.playerApp && playerApp.wifi && String(playerApp.wifi.lastError)")+" "+js("document.body.innerText.slice(0,75)"));
    }
    @Test public void pairAndReceive()throws Exception{
        String raw=InstrumentationRegistry.getArguments().getString("playeriumQr");
        Assume.assumeTrue(raw!=null&&android.os.Build.FINGERPRINT.contains("generic"));
        boolean presence="1".equals(InstrumentationRegistry.getArguments().getString("presence"));
        boolean controls="1".equals(InstrumentationRegistry.getArguments().getString("controls"));
        if(presence||controls)WifiLink.port=49736;
        Context c=inst.getTargetContext();
        MainActivity activity=(MainActivity)inst.startActivitySync(new Intent(c,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        java.lang.reflect.Field field=MainActivity.class.getDeclaredField("webView");field.setAccessible(true);web=(WebView)field.get(activity);

        if(presence){
            waitFor("window.playerApp && playerApp.wifi && playerApp.wifi.ready");
            js("playerApp.wifi.set({auto:false})");
        }
        if(!"resume".equals(raw)){
            String data=new String(android.util.Base64.decode(raw,android.util.Base64.URL_SAFE),java.nio.charset.StandardCharsets.UTF_8);
            JSONObject qr=new JSONObject(data).put("ips",new JSONArray().put("10.0.2.2"));
            inst.runOnMainSync(()->activity.onActivityResult(WifiLink.QR,-1,new Intent().putExtra("SCAN_RESULT",qr.toString())));
        }
        waitFor("window.playerApp && playerApp.wifi && playerApp.wifi.ready");
        if(presence||controls)waitFor("playerApp.wifi.remote.peers.size===1");
        assertTrue("Pair not stored", c.getSharedPreferences("wifi-v1",Context.MODE_PRIVATE).contains("peer"));
        if(presence){
            // Do not exchange library data. Let the original QR request age out.
            Thread.sleep(63000);
            js("playerApp.wifi.call('status').then(v=>window.phoneOnline=v[0]&&v[0].online)");
            waitFor("window.phoneOnline!==undefined");
            assertEquals("true",js("window.phoneOnline"));
            js("playerApp.player.setVolume(.31);playerApp.wifi.remote.publish(true)");
            waitFor("playerApp.wifi.remote.peers.size===0");
            js("playerApp.wifi.call('status').then(v=>window.sawOffline=v.length===1&&!v[0].online)");
            waitFor("window.sawOffline!==undefined");
            assertEquals("true",js("window.sawOffline"));
            waitFor("playerApp.wifi.remote.peers.size===1");
            waitFor("window.rejoined || (playerApp.wifi.call('status').then(v=>window.rejoined=v[0]&&v[0].online),false)");
            assertEquals("true",js("window.rejoined"));
            Thread.sleep(2500);
            return;
        }
        js("playerApp.wifi.tick(true)");
        waitFor("playerApp.library.getTracks().some(t=>t.title==='LAN sample')");
        assertEquals("true",js("playerApp.library.getTracks().filter(t=>t.title==='LAN sample').length===1"));
        if(!"resume".equals(raw)){
            js("playerApp.library.toggleLike(playerApp.library.getTracks().find(t=>t.title==='LAN sample').id).then(()=>playerApp.wifi.tick(true))");
            waitFor("playerApp.library.getTracks().find(t=>t.title==='LAN sample').liked");
        }
        if(controls){
            waitFor("playerApp.ui.player.remoteOutput && playerApp.ui.player.isPlaying && document.getElementById('mobileMiniTitle').textContent==='LAN sample'");
            js("document.getElementById('mobileMiniPlayer').click()");
            waitFor("document.getElementById('mobileFullscreenPlayer').classList.contains('active') && playerApp.ui.player.getCurrentTime()>4");
            js("document.getElementById('btnMobileFsPlayPause').click()");
            waitFor("!playerApp.ui.player.isPlaying");
            js("playerApp.ui.player.seekToTime(12)");
            waitFor("Math.abs(playerApp.ui.player.getCurrentTime()-12)<.5");
            js("document.getElementById('btnMobileFsPlayPause').click()");
            waitFor("playerApp.ui.player.isPlaying");
            android.media.AudioManager audio=(android.media.AudioManager)c.getSystemService(Context.AUDIO_SERVICE);
            js("AndroidBridge.setMediaVolume(.65)");
            int old=audio.getStreamVolume(android.media.AudioManager.STREAM_MUSIC);
            inst.runOnMainSync(()->{
                activity.dispatchKeyEvent(new android.view.KeyEvent(0,android.view.KeyEvent.KEYCODE_VOLUME_UP));
                activity.dispatchKeyEvent(new android.view.KeyEvent(1,android.view.KeyEvent.KEYCODE_VOLUME_UP));
            });
            waitFor("Math.abs(playerApp.ui.player.volume-.35)<.015");
            assertEquals(old,audio.getStreamVolume(android.media.AudioManager.STREAM_MUSIC));
            waitFor("playerApp.player.isPlaying && !playerApp.ui.player.remoteOutput");
            waitFor("Math.abs(AndroidBridge.getMediaVolume()-.4)<.045");
            assertNotEquals(old,audio.getStreamVolume(android.media.AudioManager.STREAM_MUSIC));
            waitFor("!playerApp.player.isPlaying && playerApp.ui.player.remoteOutput");
        }
        if("1".equals(InstrumentationRegistry.getArguments().getString("connect"))){
            waitFor("playerApp.wifi.remote.peers.size===1");
            waitFor("playerApp.player.currentTrack && playerApp.player.currentTrack.title==='LAN sample' && playerApp.player.isPlaying");
            waitFor("Math.abs(playerApp.player.volume-.37)<.05");
            waitFor("!playerApp.player.isPlaying");
        }
        js("playerApp.wifi.call('status').then(v=>window.peerOnline=v[0]&&v[0].online)");
        waitFor("window.peerOnline || (playerApp.wifi.call('status').then(v=>window.peerOnline=v[0]&&v[0].online),false)");
    }
}
