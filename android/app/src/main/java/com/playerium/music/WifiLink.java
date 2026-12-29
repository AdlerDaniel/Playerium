package com.playerium.music;

import android.content.*;
import android.net.Uri;
import android.net.nsd.*;
import android.util.Base64;
import android.webkit.*;
import com.journeyapps.barcodescanner.ScanOptions;
import org.json.*;
import java.io.*;
import java.net.*;
import java.security.*;
import java.security.cert.X509Certificate;
import java.security.cert.CertificateException;
import java.util.*;
import java.util.concurrent.*;
import javax.net.ssl.*;
import static java.nio.charset.StandardCharsets.UTF_8;

final class WifiLink {
    static final int QR=4791, BLOCK=4*1024*1024;
    private final MainActivity owner;
    private final WebView view;
    private final SharedPreferences prefs;
    private final ExecutorService metaWorker=Executors.newSingleThreadExecutor();
    private final ExecutorService hashWorker=Executors.newFixedThreadPool(2);
    private final ExecutorService transferWorker=Executors.newFixedThreadPool(3);
    private final Map<String,SSLContext> sslCache=new ConcurrentHashMap<>();
    private final File root;
    private final Map<String,String> sources=new ConcurrentHashMap<>();
    private int scanId;
    private volatile boolean closed;
    private volatile JSONObject peer;
    static int port=48736;
    // The control socket is authenticated only once the PC sends a frame back.
    // Bind both signals to the exact pairing, including after a QR replacement.
    private volatile JSONObject confirmedPeer;
    private volatile Presence recent;
    private static final class Presence {
        final JSONObject peer;
        final long at=android.os.SystemClock.elapsedRealtime();
        Presence(JSONObject peer){this.peer=peer;}
    }

    private JSONArray status() throws JSONException {
        JSONObject p=peer;
        JSONArray result=new JSONArray();
        if(p==null)return result;
        Presence last=recent;
        SSLSocket socket=live;
        boolean active=confirmedPeer==p && socket!=null && !socket.isClosed();
        boolean fresh=last!=null && last.peer==p && android.os.SystemClock.elapsedRealtime()-last.at<60000;
        return result.put(new JSONObject().put("id",p.getString("pin"))
            .put("online",active||fresh).put("host",p.getString("host")));
    }

    WifiLink(MainActivity owner,WebView view){
        this.owner=owner;this.view=view;
        prefs=owner.getSharedPreferences("wifi-v1",Context.MODE_PRIVATE);
        root=new File(MusicEngine.managedDirectory(owner),"WiFi");
        root.mkdirs();
        try {peer=new JSONObject(prefs.getString("peer",""));}catch(Exception ignored){}
    }
        // The control connection never waits for the file-transfer executor.
    private volatile SSLSocket live;
    private volatile boolean controlEnabled;
    private final ExecutorService sender=Executors.newSingleThreadExecutor();
    private synchronized void startControl(){
        if(controlEnabled)return;
        controlEnabled=true;
        Thread thread=new Thread(()->{
            while(!closed){
                JSONObject current=peer;
                if(current!=null)try{connect(current);}catch(Exception ignored){}
                try{Thread.sleep(1500);}catch(InterruptedException e){return;}
            }
        },"Playerium control");
        thread.setDaemon(true);thread.start();
    }
    private void dropControl(){
        SSLSocket s=live;
        if(s!=null)try{s.close();}catch(IOException ignored){}
    }
    private void event(String id,String data){
        if(!closed)view.post(()->{if(!closed)view.evaluateJavascript("window.playeriumControl && window.playeriumControl("+JSONObject.quote(id)+",JSON.parse("+JSONObject.quote(data)+"))",null);});
    }
    private void connect(JSONObject p)throws Exception{
        String id=p.getString("pin"),host=p.getString("host");
        if(!host.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}")||!InetAddress.getByName(host).isSiteLocalAddress())throw new IOException();
        try(SSLSocket s=(SSLSocket)pinned(id).getSocketFactory().createSocket()){
            s.setTcpNoDelay(true);s.connect(new InetSocketAddress(host,port+1),3000);s.setSoTimeout(25000);
            s.startHandshake();
            if(!id.equals(hex(MessageDigest.getInstance("SHA-256").digest(s.getSession().getPeerCertificates()[0].getEncoded())))||p!=peer||closed)return;
            OutputStream out=s.getOutputStream();out.write(p.getString("token").getBytes(UTF_8));out.flush();
            live=s;
            // Prepare Media3 once on a live, pinned connection, before a handoff arrives.
            owner.runOnUiThread(()->{
                if(!closed&&live==s&&owner.isForeground())MediaNotificationService.warm(owner);
            });
            event(id,"{\"type\":\"connected\"}");
            try{
                BufferedInputStream in=new BufferedInputStream(s.getInputStream());
                ByteArrayOutputStream data=new ByteArrayOutputStream();
                for(int c;!closed&&p==peer&&(c=in.read())!=-1;){
                    if(c==10){
                        String frame=data.toString("UTF-8");
                        data.reset();
                        if(frame.isEmpty()||p!=peer)continue;
                        confirmedPeer=p;
                        if("{\"type\":\"ping\"}".equals(frame)){
                            JSONObject pong=new JSONObject().put("type","pong");
                            control(-1,new JSONObject().put("id",id).put("data",pong).toString());
                        }else event(id,frame);
                    }
                    else if(data.size()<BLOCK)data.write(c);else throw new IOException();
                }
            }finally{confirmedPeer=null;live=null;event(id,"{\"type\":\"disconnected\"}");}
        }
    }
    void confirmHandoff(JSONObject ack){
        if(closed)return;
        try{
            JSONObject data=new JSONObject().put("type","started").put("token",ack.getString("token"));
            control(-1,new JSONObject().put("id",ack.getString("peer")).put("data",data).toString());
        }catch(Exception ignored){} // The WebView also confirms after verifying the state.
    }
    private synchronized void control(int id,String input){
        if(closed)return;
        SSLSocket s=live;
        sender.execute(()->{
            try{
                JSONObject a=new JSONObject(input);
                if(s==null||s!=live||!peer.getString("pin").equals(a.getString("id")))throw new IOException();
                byte[] data=(a.getJSONObject("data").toString()+"\n").getBytes(UTF_8);
                if(data.length>BLOCK)throw new IOException();
                if(closed)return;
                OutputStream out=s.getOutputStream();out.write(data);out.flush();reply(id,true,"");
            }catch(Exception e){reply(id,null,"Устройство недоступно");}
        });
    }

    synchronized void close(){
        if(closed)return;
        closed=true;
        metaWorker.shutdownNow();
        hashWorker.shutdownNow();
        transferWorker.shutdownNow();
        // TLS close_notify performs network I/O. onDestroy runs on the UI thread.
        sender.execute(this::dropControl);
        sender.shutdown();
    }
    private void reply(int id,Object value,String error){
        if(id==-1)return;
        if(!closed)view.post(()->{if(!closed)view.evaluateJavascript("window.wifiDone && window.wifiDone("+id+","+JSONObject.quote(String.valueOf(value))+","+JSONObject.quote(error)+")",null);});
    }
    @JavascriptInterface public void request(int id,String op,String input){
        // Never queue a status lookup behind hashing, mDNS or a slow download.
        if("status".equals(op)){
            try{reply(id,status().toString(),"");}
            catch(JSONException e){reply(id,null,"Не удалось проверить подключение");}
            return;
        }
        if("standby".equals(op)){
            try{
                JSONObject data=new JSONObject(input);
                owner.runOnUiThread(()->{
                    MediaNotificationService.prepareStandby(data);
                    reply(id,true,"");
                });
            }catch(Exception e){reply(id,null,"Не удалось подготовить трек");}
            return;
        }
        if("controlStart".equals(op)){startControl();reply(id,true,"");return;}
        if("control".equals(op)){control(id,input);return;}
        if("scan".equals(op)){
            scanId=id;
            owner.runOnUiThread(()->{
                ScanOptions options=new ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setBeepEnabled(false).setOrientationLocked(false).setPrompt("Наведите камеру на QR-код Playerium на ПК");
                owner.startActivityForResult(options.createScanIntent(owner),QR);
            });
        }else {
            ExecutorService pool="push".equals(op)||"receive".equals(op)?transferWorker:("hash".equals(op)||"stage".equals(op)||"register".equals(op)?hashWorker:metaWorker);
            pool.execute(()->{
                try{Object v=call(op,new JSONObject(input));reply(id,v instanceof String?JSONObject.quote((String)v):String.valueOf(v),"");}
                catch(Exception e){
                    String detail=e.getMessage();
                    String msg=e instanceof SecurityException?(detail!=null&&!detail.isEmpty()?detail:"Проверьте сопряжение и доступ к файлу"):(detail!=null&&detail.startsWith("HTTP ")?detail:"Нет связи с ПК или файл недоступен");
                    reply(id,null,msg);
                }
            });
        }
    }
    void result(Intent intent){
        String raw=intent==null?null:intent.getStringExtra("SCAN_RESULT");
        int id=scanId;
        if(raw==null){reply(id,null,"Сканирование отменено");return;}
        metaWorker.execute(()->{
            try{
                JSONObject next=new JSONObject(raw);
                if(next.getInt("v")!=1||!valid(next.getString("pin"))||!valid(next.getString("secret")))throw new IOException();
                byte[] key=new byte[32];new SecureRandom().nextBytes(key);next.put("token",hex(key));
                JSONArray ips=next.getJSONArray("ips");
                boolean paired=false;
                for(int i=0;i<Math.min(ips.length(),12);i++){
                    try{next.put("host",ips.getString(i));send(next,"pair",null);paired=true;break;}catch(Exception ignored){}
                }
                if(!paired)throw new IOException();
                next.remove("secret");persist(next);reply(id,true,"");
            }catch(Exception e){reply(id,null,"Не удалось подключиться. Проверьте сеть и обновите QR-код.");}
        });
    }
    private void persist(JSONObject v)throws IOException{
        if(!prefs.edit().putString("peer",v.toString()).commit())throw new IOException();
        peer=v;dropControl();
    }
    private static boolean valid(String h){return h.matches("[a-f0-9]{64}");}
    private static String hex(byte[] data){
        StringBuilder s=new StringBuilder();for(byte b:data)s.append(String.format(Locale.ROOT,"%02x",b&255));return s.toString();
    }
    private static String hash(InputStream in)throws Exception{
        MessageDigest md=MessageDigest.getInstance("SHA-256");byte[] b=new byte[65536];
        try(InputStream f=in){for(int n;(n=f.read(b))!=-1;)md.update(b,0,n);}return hex(md.digest());
    }
    private SSLContext pinned(String pin)throws Exception{
        SSLContext cached=sslCache.get(pin);
        if(cached!=null)return cached;
        SSLContext ssl=SSLContext.getInstance("TLS");
        ssl.init(null,new TrustManager[]{new X509TrustManager(){
            public X509Certificate[] getAcceptedIssuers(){return new X509Certificate[0];}
            public void checkClientTrusted(X509Certificate[] chain,String a)throws CertificateException{throw new CertificateException();}
            public void checkServerTrusted(X509Certificate[] chain,String a)throws CertificateException{
                try{if(chain.length>0&&pin.equals(hex(MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded()))))return;}
                catch(Exception ignored){}throw new CertificateException("Wrong Playerium identity");
            }
        }},null);
        sslCache.put(pin,ssl);
        return ssl;
    }
    private byte[] send(JSONObject p,String route,byte[] body)throws Exception{
        if(closed)throw new IOException("closed");
        String host=p.getString("host"),pin=p.getString("pin");
        if(!host.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}")||!InetAddress.getByName(host).isSiteLocalAddress())throw new IOException("bad host");
        SSLContext ssl=pinned(pin);
        HttpsURLConnection c=(HttpsURLConnection)new URL("https://"+host+":"+port+"/"+route).openConnection(Proxy.NO_PROXY);
        c.setSSLSocketFactory(ssl.getSocketFactory());
        c.setHostnameVerifier((h,session)->{
            try{return host.equals(h)&&pin.equals(hex(MessageDigest.getInstance("SHA-256").digest(session.getPeerCertificates()[0].getEncoded())));}
            catch(Exception e){return false;}
        });
        c.setInstanceFollowRedirects(false);c.setConnectTimeout(2500);c.setReadTimeout(route.startsWith("get/")||route.startsWith("put/")?45000:20000);
        c.setRequestProperty("X-Device",p.getString("token"));
        if(route.equals("pair"))c.setRequestProperty("X-Invite",p.getString("secret"));
        try{
            if(body!=null){c.setDoOutput(true);c.setFixedLengthStreamingMode(body.length);try(OutputStream out=new BufferedOutputStream(c.getOutputStream(),262144)){out.write(body);out.flush();}}
            int code=c.getResponseCode();
            if(code!=200){
                String reason="";
                try(InputStream err=c.getErrorStream()){if(err!=null){byte[] eb=new byte[256];int en=err.read(eb);if(en>0)reason=new String(eb,0,en,UTF_8).trim();}}catch(Exception ignored){}
                if(code==401||code==403)throw new SecurityException("HTTP "+code+(reason.isEmpty()?"":" ("+reason+")"));
                throw new IOException("HTTP "+code+(reason.isEmpty()?"":" ("+reason+")"));
            }
            try(InputStream in=new BufferedInputStream(c.getInputStream(),262144);ByteArrayOutputStream out=new ByteArrayOutputStream()){
                byte[] b=new byte[262144];for(int n;(n=in.read(b))!=-1;){if(out.size()+n>64*1024*1024)throw new IOException("limit");out.write(b,0,n);}
                recent=new Presence(p);return out.toByteArray();
            }
        }finally{c.disconnect();}
    }
    private String discover()throws Exception{
        NsdManager nsd=(NsdManager)owner.getSystemService(Context.NSD_SERVICE);
        ArrayBlockingQueue<String> found=new ArrayBlockingQueue<>(1);
        String name="Playerium-"+peer.getString("pin").substring(0,12);
        NsdManager.DiscoveryListener listener=new NsdManager.DiscoveryListener(){
            public void onServiceFound(NsdServiceInfo info){
                if(!info.getServiceName().startsWith(name))return;
                nsd.resolveService(info,new NsdManager.ResolveListener(){
                    public void onServiceResolved(NsdServiceInfo s){if(s.getHost()!=null)found.offer(s.getHost().getHostAddress());}
                    public void onResolveFailed(NsdServiceInfo s,int e){}
                });
            }
            public void onStartDiscoveryFailed(String t,int e){}
            public void onStopDiscoveryFailed(String t,int e){}
            public void onServiceLost(NsdServiceInfo s){}
            public void onDiscoveryStarted(String t){}
            public void onDiscoveryStopped(String t){}
        };
        nsd.discoverServices("_playerium._tcp.",NsdManager.PROTOCOL_DNS_SD,listener);
        try{return found.poll(4,TimeUnit.SECONDS);}finally{nsd.stopServiceDiscovery(listener);}
    }
    private InputStream open(String uri)throws Exception{
        Uri u=Uri.parse(uri);if(!MainActivity.hasMusicPermission(owner,u))throw new SecurityException();
        InputStream f=owner.getContentResolver().openInputStream(u);if(f==null)throw new IOException();return f;
    }
    private Object call(String op,JSONObject a)throws Exception{
        if(op.equals("forget")){prefs.edit().clear().commit();peer=null;recent=null;dropControl();sources.clear();return true;}
        if(op.equals("pause"))return true;
        if(peer==null)throw new IOException();
        if(op.equals("address")){JSONObject next=new JSONObject(peer.toString()).put("host",a.getString("host"));send(next,"exchange",a.getJSONObject("state").toString().getBytes(UTF_8));persist(next);return true;}
        if(op.equals("exchange")){
            byte[] data=a.getJSONObject("state").toString().getBytes(UTF_8),answer;
            try{answer=send(peer,"exchange",data);}
            catch(IOException e){
                if(e.getMessage()!=null&&e.getMessage().startsWith("HTTP "))throw e;
                String host=discover();if(host==null)throw e;
                JSONObject next=new JSONObject(peer.toString()).put("host",host);answer=send(next,"exchange",data);persist(next);
            }
            return new JSONObject(new String(answer,UTF_8));
        }
        if(op.equals("warm")){
            owner.runOnUiThread(()->{
                if(owner.isForeground())MediaNotificationService.warm(owner);
            });
            try(InputStream f=open(a.getString("path"))){f.read(new byte[131072]);}
            return true;
        }
        if(op.equals("register")){
            String h=a.getString("hash"),uri=a.getString("path");
            if(!valid(h)||uri.isEmpty())return false;
            try{
                if(!MainActivity.hasMusicPermission(owner,Uri.parse(uri)))return false;
                sources.put(h,uri);
                return true;
            }catch(Exception ignored){return false;}
        }
        if(op.equals("hash")||op.equals("stage")){
            String uri,h;long size=a.optLong("size");
            if(op.equals("stage")){
                byte[] b=Base64.decode(a.getString("data"),Base64.DEFAULT);
                h=hex(MessageDigest.getInstance("SHA-256").digest(b));
                File f=new File(root,h+".cache");
                if(!f.exists())try(FileOutputStream out=new FileOutputStream(f)){out.write(b);}
                uri=Uri.fromFile(f).toString();size=b.length;
            }else {
                uri=a.getString("path");
                h=hash(open(uri));
            }
            sources.put(h,uri);return new JSONObject().put("hash",h).put("size",size);
        }
        String h=a.getString("hash");if(!valid(h))throw new IOException("hash");
        long size=a.getLong("size");if(size<=0||size>4294967296L)throw new IOException("size");
        if(op.equals("push")){
            String uri=sources.get(h);if(uri==null)throw new IOException("missing source");
            long pos=Long.parseLong(new String(send(peer,"offset/"+h,null),UTF_8));
            try(InputStream in=open(uri)){
                for(long left=pos;left>0;){long n=in.skip(left);if(n<=0){if(in.read()<0)throw new EOFException();n=1;}left-=n;}
                while(pos<size){
                    byte[] b=new byte[(int)Math.min(BLOCK,size-pos)];
                    new DataInputStream(in).readFully(b);send(peer,"put/"+h+"/"+pos,b);pos+=b.length;
                }
            }return true;
        }
        if(!op.equals("receive"))throw new IOException();
        boolean cover=a.optBoolean("cover");String ext=cover?"cache":a.getString("ext");
        if(cover?size>4194304:!ext.matches("mp3|wav|flac|ogg|opus|aac|m4a"))throw new IOException();
        File file=new File(root,h+"."+ext),part=new File(root,h+".part");
        if(!file.exists()){
            long pos=part.length();if(root.getUsableSpace()<size-pos+16777216)throw new IOException();
            try(FileOutputStream out=new FileOutputStream(part,true)){
                while(pos<size){
                    byte[] b=send(peer,"get/"+h+"/"+pos,null);
                    if(b.length==0||b.length>size-pos)throw new IOException();
                    out.write(b);pos+=b.length;
                }
            }
            if(!hash(new FileInputStream(part)).equals(h)){part.delete();throw new IOException();}
            if(!part.renameTo(file))throw new IOException();
        }
        if(cover){byte[] b=new byte[(int)file.length()];try(DataInputStream in=new DataInputStream(new FileInputStream(file))){in.readFully(b);}return Base64.encodeToString(b,Base64.NO_WRAP);}
        return Uri.fromFile(file).toString();
    }
}
