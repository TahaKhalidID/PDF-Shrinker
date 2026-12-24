package local.pdfshrinker;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.ColorSpace;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.ext.SdkExtensions;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Size;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import org.json.JSONArray;
import org.json.JSONObject;

/** A thin shell: shows the built-in page, and does the few things a page can't (save, share, open, receive). */
public class MainActivity extends Activity {
    private static final String HOME = "https://appassets.androidplatform.net/"; // never contacted: answered from inside the app
    private static final int PICK = 1;
    /** PDF, and Word's four file types. Phones disagree on capital letters in two of them, so both ways are listed. */
    private static final String[] TYPES = {"application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.template", "application/vnd.ms-word.document.macroEnabled.12",
        "application/vnd.ms-word.document.macroenabled.12", "application/vnd.ms-word.template.macroEnabled.12", "application/vnd.ms-word.template.macroenabled.12"};
    private WebView web;
    private ValueCallback<Uri[]> picking;
    private final List<Uri[]> choices = new CopyOnWriteArrayList<>(); // what was chosen each time, in order
    private volatile boolean pageReady;
    private volatile String waiting; // JavaScript call for a file that arrived before the page was ready

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        showPage();
        if (state == null) receive(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); receive(intent); }

    private void showPage() {
        pageReady = false;
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.bg));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setAllowFileAccess(false);
        s.setBuiltInZoomControls(true); // pinch to zoom, without the old + and - buttons
        s.setDisplayZoomControls(false);
        web.addJavascriptInterface(new Bridge(), "PhoneApp");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                String scheme = u.getScheme();
                if (!"https".equals(scheme) && !"http".equals(scheme)) return null;
                try {
                    if (u.toString().startsWith(HOME)) {
                        if ("/".equals(u.getPath())) return new WebResourceResponse("text/html", "utf-8", getAssets().open("index.html"));
                        if ("/incoming".equals(u.getPath())) return new WebResourceResponse("application/octet-stream", null, new FileInputStream(incomingFile()));
                        String[] part = u.getPath().split("/"); // /photo/2/3: the 4th photo of the 3rd choice. thumb: coarse but instant. view: sharp enough to read.
                        if (part.length == 4) {
                            Uri photo = choices.get(Integer.parseInt(part[2]))[Integer.parseInt(part[3])];
                            if ("thumb".equals(part[1])) return new WebResourceResponse("image/jpeg", null, jpeg(getContentResolver().loadThumbnail(photo, new Size(480, 480), null), 80));
                            return new WebResourceResponse("image/jpeg", null, "view".equals(part[1]) ? jpeg(decode(photo, true), 85) : jpeg(decode(photo, false), 95));
                        }
                    }
                } catch (IOException | RuntimeException | OutOfMemoryError e) { /* answered with "not found" below */ }
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", null, new ByteArrayInputStream(new byte[0]));
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return true; }
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                // the phone ran out of memory for the page: start it fresh instead of closing the app
                v.destroy();
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                showPage();
                toast("That file was too big for the phone's memory. Close other apps and try again, or use the PC.");
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (picking != null) picking.onReceiveValue(null);
                picking = cb;
                final boolean many = p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE; // the page asks for several only for photos
                Intent files = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(many ? "image/*" : "*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, many);
                if (!many) files.putExtra(Intent.EXTRA_MIME_TYPES, TYPES);
                else {
                    // Page order matters. Only newer versions of Android's own photo picker keep the order the photos are tapped in; else use the gallery app.
                    Intent picker = new Intent("android.provider.action.PICK_IMAGES").setType("image/*")
                        .putExtra("android.provider.extra.PICK_IMAGES_MAX", 100).putExtra("android.provider.extra.PICK_IMAGES_IN_ORDER", true);
                    Intent gallery = new Intent(Intent.ACTION_PICK).setDataAndType(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    boolean ordered = Build.VERSION.SDK_INT >= 30 && SdkExtensions.getExtensionVersion(30) >= 12;
                    if (pick(ordered ? picker : gallery) || pick(ordered ? gallery : picker)) return true;
                }
                if (pick(files)) return true;
                picking = null; toast("No file picker found on this phone."); return false;
            }
            private boolean pick(Intent i) {
                try { startActivityForResult(i, PICK); return true; } catch (RuntimeException e) { return false; }
            }
        });
        setContentView(web);
        web.loadUrl(HOME);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        if (code != PICK || picking == null) return;
        Uri[] chosen = null;
        ClipData many = result == RESULT_OK && data != null ? data.getClipData() : null;
        if (many != null && many.getItemCount() > 0) {
            chosen = new Uri[many.getItemCount()];
            for (int i = 0; i < chosen.length; i++) chosen[i] = many.getItemAt(i).getUri();
        } else if (result == RESULT_OK && data != null && data.getData() != null) chosen = new Uri[] {data.getData()};
        if (chosen != null) choices.add(chosen);
        picking.onReceiveValue(chosen);
        picking = null;
    }

    @Override public void onBackPressed() {
        web.evaluateJavascript("!!(window.goBack && window.goBack())", handled -> { if (!"true".equals(handled)) finish(); });
    }

    @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }

    /** Any photo Android can open (also HEIC), the right way up. Small: just enough for the width of a phone screen, which is also much faster. */
    private Bitmap decode(Uri u, boolean small) throws IOException {
        return ImageDecoder.decodeBitmap(ImageDecoder.createSource(getContentResolver(), u), (d, info, source) -> {
            d.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
            d.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB));
            long w = info.getSize().getWidth(), h = info.getSize().getHeight();
            int k = 1;
            while (small && (w / (2 * k) >= 1080 || w * h / k / k > 12_000_000)) k *= 2;
            d.setTargetSampleSize(k);
        });
    }

    private static InputStream jpeg(Bitmap b, int quality) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        b.compress(Bitmap.CompressFormat.JPEG, quality, out);
        b.recycle();
        return new ByteArrayInputStream(out.toByteArray());
    }

    // ------------------------------------------------ files sent with "Share" ----
    private File incomingFile() { return new File(getCacheDir(), "incoming"); }

    private void receive(Intent intent) {
        // reopening the app from the recent apps list repeats the old intent: that must not shrink the old file again
        if (intent == null || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        Uri u = null;
        final boolean shared = Intent.ACTION_SEND.equals(intent.getAction()); // shared: start at once. Opened: wait for a tap.
        if (shared) u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        else if (Intent.ACTION_VIEW.equals(intent.getAction())) u = intent.getData();
        if (u == null || !ContentResolver.SCHEME_CONTENT.equals(u.getScheme())) return;
        final Uri from = u;
        new Thread(() -> {
            try {
                File f = incomingFile();
                try (InputStream in = getContentResolver().openInputStream(from); OutputStream out = new FileOutputStream(f)) { copy(in, out); }
                String js = "receivePdf(" + JSONObject.quote(nameOf(from)) + "," + f.length() + ",'/incoming?" + System.nanoTime() + "'," + shared + ")";
                runOnUiThread(() -> { if (pageReady) web.evaluateJavascript(js, null); else waiting = js; });
            } catch (Exception e) { toast("Couldn't read that file."); }
        }).start();
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        if (in == null) throw new IOException("no data");
        byte[] b = new byte[1 << 16];
        for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
    }

    private String nameOf(Uri u) {
        try (Cursor c = getContentResolver().query(u, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (RuntimeException e) { /* some apps don't tell the name */ }
        return "document";
    }

    /** The type Android itself uses for this ending. With any other type it would add a second ending to the name. */
    private static String typeOf(String name) {
        String t = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT));
        return t != null ? t : "application/octet-stream";
    }

    private void toast(String text) { runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_LONG).show()); }

    // ------------------------------------------------- called from the page ----
    /** Shrunk files get their own folder, so they can keep the exact name of the original sitting in Downloads. */
    private static final String FOLDER = Environment.DIRECTORY_DOWNLOADS + "/PDF Shrinker/";
    private static class Saving { String name; File temp; OutputStream out; }

    public class Bridge {
        private final Map<String, Saving> saves = new ConcurrentHashMap<>();
        private int count;

        @JavascriptInterface public void ready() {
            runOnUiThread(() -> { pageReady = true; if (waiting != null) { web.evaluateJavascript(waiting, null); waiting = null; } });
        }

        /** Which choice was the last one, for addresses such as /thumb/2/0. */
        @JavascriptInterface public int round() { return choices.size() - 1; }

        @JavascriptInterface public void working(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        /** Remembers which files were made from which original, as "address, line break, name". */
        private final SharedPreferences made = getSharedPreferences("made", MODE_PRIVATE);
        private String key(String original) { return original.toLowerCase(Locale.ROOT); }

        /** Files still in this app's folder that were made from this original, or that already use the new name. */
        private Map<Uri, String> earlierFiles(String original, String newName) {
            Set<String> mine = made.getStringSet(key(original), Collections.emptySet());
            Map<Uri, String> found = new LinkedHashMap<>();
            Uri all = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
            try (Cursor c = getContentResolver().query(all, new String[] {MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME},
                    MediaStore.MediaColumns.RELATIVE_PATH + "=?", new String[] {FOLDER}, MediaStore.MediaColumns.DISPLAY_NAME)) {
                while (c != null && c.moveToNext()) {
                    Uri u = ContentUris.withAppendedId(all, c.getLong(0));
                    String name = c.getString(1);
                    // a file that was renamed or moved since no longer matches, so it is left alone
                    if (name != null && (key(name).equals(key(newName)) || mine.contains(u + "\n" + name))) found.put(u, name);
                }
            }
            return found;
        }

        @JavascriptInterface public String earlier(String original, String newName) {
            try { return new JSONArray(earlierFiles(original, newName).values()).toString(); } catch (Exception e) { return "[]"; }
        }

        @JavascriptInterface public void removeEarlier(String original, String newName) {
            try {
                for (Uri u : earlierFiles(original, newName).keySet()) {
                    try { getContentResolver().delete(u, null, null); } catch (RuntimeException e) { /* the new file then gets a number, and the page says so */ }
                }
                made.edit().remove(key(original)).apply();
            } catch (Exception e) { /* same */ }
        }

        /** The new file is first written to a private temporary file, so a failed save never leaves half a file. */
        @JavascriptInterface public String saveStart(String name) {
            Saving s = new Saving();
            try {
                s.name = name;
                s.temp = File.createTempFile("new", ".tmp", getCacheDir());
                s.out = new FileOutputStream(s.temp);
                String id = "s" + (++count);
                saves.put(id, s);
                return id;
            } catch (Exception e) { drop(s); return ""; }
        }

        @JavascriptInterface public boolean saveChunk(String id, String base64) {
            Saving s = saves.get(id);
            if (s == null) return false;
            try { s.out.write(Base64.decode(base64, Base64.DEFAULT)); return true; }
            catch (Exception e) { saves.remove(id); drop(s); return false; }
        }

        /** Forgets files that were started but not finished. */
        @JavascriptInterface public void saveCancel() {
            for (Saving s : saves.values()) drop(s);
            saves.clear();
        }

        /** Moves the finished file to Downloads/PDF Shrinker. Android adds (1) if the name is still taken. */
        @JavascriptInterface public String saveEnd(String id, String original) {
            Saving s = saves.remove(id);
            if (s == null) return "{}";
            Uri file = null;
            try {
                s.out.close();
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, s.name);
                v.put(MediaStore.MediaColumns.MIME_TYPE, typeOf(s.name));
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, FOLDER);
                v.put(MediaStore.MediaColumns.IS_PENDING, 1);
                file = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                try (InputStream in = new FileInputStream(s.temp); OutputStream out = getContentResolver().openOutputStream(file)) { copy(in, out); }
                v.clear();
                v.put(MediaStore.MediaColumns.IS_PENDING, 0);
                getContentResolver().update(file, v, null, null);
                long size;
                try (android.content.res.AssetFileDescriptor f = getContentResolver().openAssetFileDescriptor(file, "r")) { size = f.getLength(); }
                String name = nameOf(file);
                Set<String> list = new HashSet<>(made.getStringSet(key(original), Collections.emptySet()));
                list.add(file + "\n" + name);
                made.edit().putStringSet(key(original), list).apply();
                return new JSONObject().put("uri", file.toString()).put("name", name).put("size", size).toString();
            } catch (Exception e) {
                try { if (file != null) getContentResolver().delete(file, null, null); } catch (RuntimeException e2) { /* nothing left to remove */ }
                return "{}";
            } finally { drop(s); }
        }

        private void drop(Saving s) {
            try { if (s.out != null) s.out.close(); } catch (IOException e) { /* removing it anyway */ }
            if (s.temp != null) s.temp.delete();
        }

        @JavascriptInterface public void open(String uri) {
            Uri u = Uri.parse(uri);
            start(new Intent(Intent.ACTION_VIEW).setDataAndType(u, typeOf(nameOf(u))), "Open with");
        }

        @JavascriptInterface public void share(String uri) {
            Uri u = Uri.parse(uri);
            Intent i = new Intent(Intent.ACTION_SEND).setType(typeOf(nameOf(u))).putExtra(Intent.EXTRA_STREAM, u);
            i.setClipData(ClipData.newRawUri(null, u));
            start(i, "Share");
        }

        private void start(Intent i, String title) {
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(i, title);
            chooser.putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, new android.content.ComponentName[] {getComponentName()});
            runOnUiThread(() -> { try { startActivity(chooser); } catch (RuntimeException e) { toast("No app found for this. The file is in Downloads."); } });
        }
    }
}
