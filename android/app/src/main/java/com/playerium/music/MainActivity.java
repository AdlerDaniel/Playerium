package com.playerium.music;

import android.Manifest;
import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Base64;
import android.media.MediaMetadataRetriever;
import android.media.AudioManager;
import android.view.KeyEvent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.content.UriPermission;
import androidx.webkit.WebViewAssetLoader;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.documentfile.provider.DocumentFile;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends AppCompatActivity {
    private static volatile MainActivity instance;
    private WebView webView;
    private WifiLink wifi;
    private ValueCallback<Uri[]> uploadMessage;
    private boolean uploadImages;
    private final static int FILECHOOSER_RESULTCODE = 1001;
    private final static int FOLDER_PICKER_RESULTCODE = 1002;
    private final static int VOICE_SEARCH_RESULTCODE = 1003;
    private final static int PERMISSION_REQUEST_CODE = 2001;

    private final java.util.Map<String, JSONObject> metadataCache = new java.util.LinkedHashMap<>(128, 0.75f, true);

    private AppUpdater updater;
    private boolean foreground;
    private volatile boolean computerVolumeKeys;
    private int capturedVolumeKey;

    @Override public boolean dispatchKeyEvent(KeyEvent e) {
        int key=e.getKeyCode();
        if(key==KeyEvent.KEYCODE_VOLUME_UP||key==KeyEvent.KEYCODE_VOLUME_DOWN){
            if(e.getAction()==KeyEvent.ACTION_UP && capturedVolumeKey==key){
                capturedVolumeKey=0;
                return true;
            }
            if(foreground && computerVolumeKeys && webView!=null && e.getAction()==KeyEvent.ACTION_DOWN){
                capturedVolumeKey=key;
                int step=key==KeyEvent.KEYCODE_VOLUME_UP?1:-1;
                webView.evaluateJavascript("window.playeriumComputerVolume && window.playeriumComputerVolume("+step+")",null);
                return true;
            }
        }
        return super.dispatchKeyEvent(e);
    }

    private AudioManager mediaAudio(){
        return (AudioManager)getApplicationContext().getSystemService(Context.AUDIO_SERVICE);
    }
    static double mediaVolume(AudioManager manager){
        int stream=AudioManager.STREAM_MUSIC;
        int min=Build.VERSION.SDK_INT>=28?manager.getStreamMinVolume(stream):0;
        return (double)(manager.getStreamVolume(stream)-min)/Math.max(1,manager.getStreamMaxVolume(stream)-min);
    }

    public static MainActivity getInstance() {
        return instance;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        instance = this;
        RetiredFeatures.disable(this);

        updater = new AppUpdater(this);
        webView = new WebView(this);
        // The stock Android 10 WebView 74 rasterizer can drop whole tiles
        // during scrolling and keyboard resizes. Keep accelerated rendering on newer engines.
        android.content.pm.PackageInfo provider = androidx.webkit.WebViewCompat.getCurrentWebViewPackage(this);
        if (provider != null && provider.versionName != null && provider.versionName.startsWith("74.")) {
            webView.setLayerType(android.view.View.LAYER_TYPE_SOFTWARE, null);
        }
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMediaPlaybackRequiresUserGesture(false);

        // Add JavaScript Interface for Android Media Session, Folder Picker, and Updater
        wifi = new WifiLink(this,webView);
        webView.addJavascriptInterface(wifi,"PlayeriumWifi");
        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this)).build();
        webView.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                // Never load remote pages into a WebView with a native bridge.
                if (url != null) {
                    try { if (isWebUrl(url)) startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); }
                    catch (Exception ignored) {}
                }
                return true;
            }
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(intent);
                } catch (Exception e) {
                    e.printStackTrace();
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                if (uploadMessage != null) {
                    uploadMessage.onReceiveValue(null);
                    uploadMessage = null;
                }
                uploadMessage = filePathCallback;
                uploadImages = WebFileChooser.images(fileChooserParams);

                Intent intent = WebFileChooser.intent(fileChooserParams);
                try {
                    startActivityForResult(intent, FILECHOOSER_RESULTCODE);
                } catch (Exception e) {
                    uploadMessage = null;
                    return false;
                }
                return true;
            }
        });

        boolean migrated = getSharedPreferences("playerium", MODE_PRIVATE).getBoolean("secure_origin_migrated", false);
        webView.loadUrl(migrated ? "https://appassets.androidplatform.net/assets/index.html" : "file:///android_asset/migration.html");

        checkAndRequestPermissions();
    }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        MediaNotificationService.resumeIfSaved(this);
        if (updater != null) updater.onResume();
        if(webView!=null)webView.evaluateJavascript("window.onNativePlayerState && window.onNativePlayerState("+MediaNotificationService.currentState()+");",null);
        if (webView != null) webView.evaluateJavascript("window.playerApp && window.playerApp.library && window.playerApp.library.db && window.playerApp.library.initFolderWatchers();", null);
    }

    private void checkAndRequestPermissions() {
        List<String> permissionsNeeded = new ArrayList<>();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                permissionsNeeded.add(Manifest.permission.POST_NOTIFICATIONS);
            }
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_MEDIA_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                permissionsNeeded.add(Manifest.permission.READ_MEDIA_AUDIO);
            }
        } else {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                permissionsNeeded.add(Manifest.permission.READ_EXTERNAL_STORAGE);
            }
        }

        if (!permissionsNeeded.isEmpty()) {
            ActivityCompat.requestPermissions(this, permissionsNeeded.toArray(new String[0]), PERMISSION_REQUEST_CODE);
        }
    }

    void confirmHandoff(JSONObject ack){
        if(wifi!=null)wifi.confirmHandoff(ack);
    }
    public void sendPlayerState(final JSONObject state) {
        runOnUiThread(() -> {
            if (webView != null) webView.evaluateJavascript("window.onNativePlayerState && window.onNativePlayerState(" + state + ");", null);
        });
    }

    static boolean hasMusicPermission(Context context, Uri uri) {
        if("file".equals(uri.getScheme())) {
            try {java.io.File file=new java.io.File(uri.getPath());return file.isFile()&&file.getCanonicalPath().startsWith(MusicEngine.managedDirectory(context).getCanonicalPath()+java.io.File.separator);}
            catch(Exception e){return false;}
        }
        if (!"content".equals(uri.getScheme())) return false;
        if(context.checkUriPermission(uri,android.os.Process.myPid(),android.os.Process.myUid(),Intent.FLAG_GRANT_READ_URI_PERMISSION)==PackageManager.PERMISSION_GRANTED)return true;
        for (UriPermission permission : context.getContentResolver().getPersistedUriPermissions()) {
            if (!permission.isReadPermission()) continue;
            if (uri.equals(permission.getUri())) return true;
            try {
                if (android.provider.DocumentsContract.getTreeDocumentId(uri).equals(android.provider.DocumentsContract.getTreeDocumentId(permission.getUri()))
                    && uri.getAuthority().equals(permission.getUri().getAuthority())) {
                    // Document IDs are opaque, not filesystem paths. The provider
                    // enforces the actual descendant relationship when opened.
                    return true;
                }
            } catch (Exception ignored) {}
        }
        return false;
    }

    private static boolean isWebUrl(String value) {
        Uri uri = Uri.parse(value);
        return ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme())) && uri.getHost() != null;
    }

    public class AndroidBridge {
        @JavascriptInterface
        public String getAppName() { return getString(R.string.app_name); }
        @JavascriptInterface public void saveLegacyLibrary(final String data) {
            runOnUiThread(() -> {
                if (webView == null || !"file:///android_asset/migration.html".equals(webView.getUrl())) return;
                if (!getSharedPreferences("playerium", MODE_PRIVATE).contains("legacy_library"))
                    getSharedPreferences("playerium", MODE_PRIVATE).edit().putString("legacy_library", data).apply();
                webView.loadUrl("https://appassets.androidplatform.net/assets/index.html");
            });
        }
        @JavascriptInterface public String getLegacyLibrary() {
            return getSharedPreferences("playerium", MODE_PRIVATE).getString("legacy_library", "");
        }
        @JavascriptInterface public void completeLegacyMigration() {
            getSharedPreferences("playerium", MODE_PRIVATE).edit().putBoolean("secure_origin_migrated", true).remove("legacy_library").apply();
        }

        @JavascriptInterface public double getMediaVolume(){return mediaVolume(mediaAudio());}
        @JavascriptInterface public double setMediaVolume(double fraction){
            AudioManager manager=mediaAudio();
            int stream=AudioManager.STREAM_MUSIC;
            int min=Build.VERSION.SDK_INT>=28?manager.getStreamMinVolume(stream):0;
            int max=manager.getStreamMaxVolume(stream);
            if(!Double.isNaN(fraction)&&!manager.isVolumeFixed()){
                int value=min+(int)Math.round(Math.max(0,Math.min(1,fraction))*(max-min));
                try{manager.setStreamVolume(stream,value,0);}catch(SecurityException ignored){}
            }
            return mediaVolume(manager);
        }
        @JavascriptInterface public void routeVolumeKeys(boolean computer){computerVolumeKeys=computer;}
        @JavascriptInterface public void setPlaybackQueue(final String queue) {
            MediaNotificationService.submitQueue(MainActivity.this, queue);
        }
        @JavascriptInterface public boolean selectPlaybackTrack(String id,int index,boolean play,double position,double requestedAt){
            return MediaNotificationService.selectTrack(id,index,play,Math.max(0,(long)position),(long)requestedAt);
        }
        @JavascriptInterface public void playbackCommand(final String command, final double value) {
            runOnUiThread(() -> startService(new Intent(MainActivity.this, MediaNotificationService.class)
                .putExtra("command", command).putExtra("value", value)));
        }
        @JavascriptInterface public void startVoiceSearch() {
            runOnUiThread(() -> {
                Intent voice = new Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                voice.putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                voice.putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE, "ru-RU");
                voice.putExtra(android.speech.RecognizerIntent.EXTRA_MAX_RESULTS, 1);
                voice.putExtra(android.speech.RecognizerIntent.EXTRA_PROMPT, "Назовите песню или исполнителя");
                try { startActivityForResult(voice, VOICE_SEARCH_RESULTCODE); }
                catch (android.content.ActivityNotFoundException e) { sendVoiceSearchResult("", "На устройстве недоступен голосовой ввод."); }
                catch (SecurityException e) { sendVoiceSearchResult("", "Не удалось открыть голосовой ввод. Введите запрос вручную."); }
            });
        }
        @JavascriptInterface public void clearSelectedFiles() { getSharedPreferences("playerium", MODE_PRIVATE).edit().remove("selected_music_files").apply(); }
        @JavascriptInterface public String getPlaybackState() { return MediaNotificationService.currentState(); }
        @JavascriptInterface public void storePlaybackArtwork(String id,String base64) { PlaybackArtwork.storeAsync(MainActivity.this,id,base64); }
        @JavascriptInterface public void musicRequest(String id,String operation,String payload) { MusicEngine.get(MainActivity.this).request(id,operation,payload); }
        @JavascriptInterface public void cancelMusic(String id) { MusicEngine.get(MainActivity.this).cancel(id); }

        @JavascriptInterface
        public void openFolderPicker() {
            runOnUiThread(() -> {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            try {
                startActivityForResult(intent, FOLDER_PICKER_RESULTCODE);
            } catch (Exception e) {
                e.printStackTrace();
            }
            });
        }

        @JavascriptInterface
        public void rescanFolder(final String folderUriStr) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        if("playerium-music".equals(folderUriStr)){runOnUiThread(()->{if(webView!=null)webView.evaluateJavascript("window.playerApp && window.playerApp.music && window.playerApp.music.restore();",null);});return;}
                        if ("android-files".equals(folderUriStr)) { scanSelectedFiles(false); return; }
                        Uri treeUri = Uri.parse(folderUriStr);
                        if (!hasMusicPermission(MainActivity.this, treeUri)) throw new SecurityException("Unauthorized folder");
                        scanFolderAndSend(treeUri, false);
                    } catch (Exception e) {
                        e.printStackTrace();
                    }
                }
            }).start();
        }

        @JavascriptInterface public void installUpdate(final String info) { updater.install(info); }
        @JavascriptInterface public String getUpdateStatus() { return updater.status(); }

        @JavascriptInterface
        public void openExternalUrl(final String url) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (!isWebUrl(url)) return;
                        Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                        browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(browserIntent);
                    } catch (Exception e) {
                        e.printStackTrace();
                    }
                }
            });
        }
    }

    public boolean isForeground() { return foreground; }
    public void resumeUpdateMonitor() { runOnUiThread(() -> { if (updater != null) updater.onResume(); }); }
    @Override protected void onPause() { foreground = false; super.onPause(); }
    void sendMusicResponse(JSONObject response) {
        runOnUiThread(()->{if(webView!=null)webView.evaluateJavascript("window.onMusicResponse && window.onMusicResponse("+response+");",null);});
    }

    public void sendUpdateState(final JSONObject state) {
        runOnUiThread(() -> {
            if (webView != null) webView.evaluateJavascript("window.playerApp && window.playerApp.onUpdateState && window.playerApp.onUpdateState(" + state + ");", null);
        });
    }

    private synchronized void scanFolderAndSend(Uri treeUri, boolean isInitial) {
        DocumentFile rootDir = DocumentFile.fromTreeUri(this, treeUri);
        if (rootDir == null || !rootDir.isDirectory()) return;

        String folderName = rootDir.getName();
        if (folderName == null || folderName.isEmpty()) {
            folderName = "Музыкальная папка";
        }

        List<DocumentFile> audioFiles = new ArrayList<>();
        try{findAudioFilesRecursively(rootDir, audioFiles);}catch(RuntimeException error){
            android.util.Log.w("Playerium","Incomplete music folder scan",error);
            if(isInitial)runOnUiThread(()->Toast.makeText(this,"Не удалось прочитать все подпапки. Проверьте доступ к выбранной папке.",Toast.LENGTH_LONG).show());
            return; // Keep the last complete scan instead of removing unseen tracks.
        }

        sendNativeFiles(folderName, treeUri.toString(), audioFiles, isInitial);
    }

    private synchronized void scanSelectedFiles(boolean isInitial) {
        List<DocumentFile> files = new ArrayList<>();
        for (String value : getSharedPreferences("playerium", MODE_PRIVATE).getStringSet("selected_music_files", java.util.Collections.emptySet())) {
            Uri uri = Uri.parse(value);
            if (!hasMusicPermission(this, uri)) continue;
            DocumentFile file = DocumentFile.fromSingleUri(this, uri);
            if (file != null && file.exists()) files.add(file);
        }
        sendNativeFiles("Мои треки", "android-files", files, isInitial);
    }

    private void sendNativeFiles(String folderName, String folderSource, List<DocumentFile> audioFiles, boolean isInitial) {
        try {
            JSONObject folderObj = new JSONObject();
            folderObj.put("folderUri", folderSource);
            folderObj.put("folderName", folderName);
            folderObj.put("isInitial", isInitial);

            JSONArray filesArray = new JSONArray();
            for (DocumentFile df : audioFiles) {
                JSONObject fileObj = new JSONObject();
                fileObj.put("name", df.getName());
                fileObj.put("uri", df.getUri().toString());
                fileObj.put("size", df.length());
                fileObj.put("lastModified", df.lastModified());
                fileObj.put("relativePath", android.provider.DocumentsContract.getDocumentId(df.getUri()));
                String cacheKey = df.getUri().toString() + ":" + df.length() + ":" + df.lastModified();
                JSONObject metadata = metadataCache.get(cacheKey);
                if (metadata == null) { metadata = readMetadata(df); metadataCache.put(cacheKey, metadata);
                    if (metadataCache.size() > 128) metadataCache.remove(metadataCache.keySet().iterator().next());
                }
                fileObj.put("metadata", metadata);
                filesArray.put(fileObj);
            }

            folderObj.put("files", filesArray);

            final String script = "window.playerApp && window.playerApp.onFolderImported && window.playerApp.onFolderImported(" + folderObj.toString() + ");";
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (webView != null) webView.evaluateJavascript(script, null);
                }
            });
        } catch (Exception e) {
            e.printStackTrace();
        }
    }

    private JSONObject readMetadata(DocumentFile file) {
        JSONObject data = new JSONObject();
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(this, file.getUri());
            data.put("title", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE));
            data.put("artist", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST));
            data.put("album", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM));
            data.put("genre", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_GENRE));
            data.put("year", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_YEAR));
            data.put("trackNo", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER));
            String duration = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            data.put("duration", duration == null ? 0 : Long.parseLong(duration) / 1000.0);
            byte[] art = retriever.getEmbeddedPicture();
            if (art != null && art.length <= 8 * 1024 * 1024) {
                BitmapFactory.Options bounds = new BitmapFactory.Options(); bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(art, 0, art.length, bounds);
                BitmapFactory.Options options = new BitmapFactory.Options(); options.inSampleSize = 1;
                while (Math.max(bounds.outWidth, bounds.outHeight) / options.inSampleSize > 1600) options.inSampleSize *= 2;
                Bitmap image = BitmapFactory.decodeByteArray(art, 0, art.length, options);
                if (image != null) {
                    ByteArrayOutputStream output = new ByteArrayOutputStream(); image.compress(Bitmap.CompressFormat.JPEG, 94, output); image.recycle();
                    data.put("pictureBase64", Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP));
                }
            }
        } catch (Exception ignored) {}
        finally { try { retriever.release(); } catch (Exception ignored) {} }
        if(file.getName()!=null&&file.getName().toLowerCase(java.util.Locale.ROOT).endsWith(".mp3"))EmbeddedLyrics.read(this,file.getUri(),data);
        return data;
    }

    private void findAudioFilesRecursively(DocumentFile dir, List<DocumentFile> results) {
        java.util.ArrayDeque<DocumentFile> pending=new java.util.ArrayDeque<>();pending.add(dir);
        java.util.Set<String> visited=new java.util.HashSet<>(),added=new java.util.HashSet<>();
        while(!pending.isEmpty()){
            DocumentFile directory=pending.removeFirst();
            if(!visited.add(directory.getUri().toString()))continue;
            if(!directory.canRead())throw new SecurityException("Нет доступа к вложенной папке музыки");
            DocumentFile[] files=directory.listFiles();if(files==null)continue;
            for (DocumentFile file : files) {
            if (file.isDirectory()) pending.addLast(file);
            else if (file.isFile()&&added.add(file.getUri().toString())) {
                String name = file.getName();
                if (name != null) {
                    String lower = name.toLowerCase(java.util.Locale.ROOT);
                    if(lower.matches("\\.playerium-[a-f0-9-]{36}\\..*")||lower.startsWith(".playerium-normalize-"))continue;
                    if (lower.endsWith(".mp3") || lower.endsWith(".flac") || lower.endsWith(".wav") ||
                        lower.endsWith(".ogg") || lower.endsWith(".m4a") || lower.endsWith(".aac") || lower.endsWith(".opus")) {
                        results.add(file);
                    }
                }
            }
        }
        }
    }

    private void sendVoiceSearchResult(String text, String error) {
        try {
            org.json.JSONObject result = new org.json.JSONObject().put("text", text).put("error", error);
            webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('playerium-voice-result',{detail:" + result.toString() + "}));", null);
        } catch (org.json.JSONException ignored) { }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, @Nullable Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if(requestCode==WifiLink.QR){wifi.result(data);return;}
        if (requestCode == VOICE_SEARCH_RESULTCODE) {
            java.util.ArrayList<String> matches = resultCode == RESULT_OK && data != null ? data.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS) : null;
            sendVoiceSearchResult(matches == null || matches.isEmpty() ? "" : matches.get(0), "");
            return;
        }
        if (requestCode == FILECHOOSER_RESULTCODE) {
            if (uploadMessage == null) return;
            if(uploadImages){uploadMessage.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode,data));uploadMessage=null;uploadImages=false;return;}
            // Import persistent native URIs; no full audio files cross the WebView bridge.
            uploadMessage.onReceiveValue(null);
            uploadMessage = null;
            if (resultCode == RESULT_OK && data != null) {
                java.util.Set<String> saved = new java.util.HashSet<>(getSharedPreferences("playerium", MODE_PRIVATE)
                    .getStringSet("selected_music_files", java.util.Collections.emptySet()));
                List<Uri> selected = new ArrayList<>();
                if (data.getData() != null) selected.add(data.getData());
                if (data.getClipData() != null) for (int i = 0; i < data.getClipData().getItemCount(); i++) selected.add(data.getClipData().getItemAt(i).getUri());
                for (Uri uri : selected) {
                    try { getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION); saved.add(uri.toString()); }
                    catch (Exception e) { Toast.makeText(this, "Не удалось сохранить доступ. Выберите папку с музыкой.", Toast.LENGTH_LONG).show(); }
                }
                getSharedPreferences("playerium", MODE_PRIVATE).edit().putStringSet("selected_music_files", saved).apply();
                new Thread(() -> scanSelectedFiles(true)).start();
            }
        } else if (requestCode == FOLDER_PICKER_RESULTCODE && resultCode == RESULT_OK && data != null) {
            final Uri treeUri = data.getData();
            if (treeUri != null) {
                try {
                    getContentResolver().takePersistableUriPermission(
                        treeUri,
                        (data.getFlags() & Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != 0
                            ? Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                            : Intent.FLAG_GRANT_READ_URI_PERMISSION
                    );
                } catch (Exception e) {
                    android.util.Log.e("Playerium","Could not persist music folder permission",e);
                    Toast.makeText(this,"Не удалось сохранить доступ к папке. Выберите её через системное окно «Файлы».",Toast.LENGTH_LONG).show();
                    return;
                }

                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        scanFolderAndSend(treeUri, true);
                    }
                }).start();
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) { super.onBackPressed(); return; }
        webView.evaluateJavascript("(function(){const ui=window.playerApp&&window.playerApp.ui;return !!(ui&&ui.handleBack());})()", result -> {
            if ("true".equals(result)) return;
            if (webView != null && webView.canGoBack()) webView.goBack();
            else MainActivity.super.onBackPressed();
        });
    }

    @Override
    protected void onDestroy() {
        if (updater != null) updater.detach();
        // A replacement Activity may already own the bridge when this one closes.
        if (instance == this) instance = null;
        if (webView != null) {
            webView.removeJavascriptInterface("PlayeriumWifi");
            wifi.close();
            webView.removeJavascriptInterface("AndroidBridge");
            android.view.ViewParent parent = webView.getParent();
            if (parent instanceof android.view.ViewGroup) ((android.view.ViewGroup) parent).removeView(webView);
            webView.destroy(); webView = null;
        }
        super.onDestroy();
    }
}
