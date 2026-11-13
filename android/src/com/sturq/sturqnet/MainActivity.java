package com.sturq.sturqnet;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

// The whole simulator is assets/index.html; this only hosts it and does file open/save.
public class MainActivity extends Activity {
    private WebView wv;
    private ValueCallback<Uri[]> pick;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        wv = new WebView(this);
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true); // autosave in localStorage
        wv.addJavascriptInterface(this, "sturqnetAndroid");
        wv.setWebChromeClient(new Chrome());
        setContentView(wv);
        // Always a fresh load: the page restores its last network from localStorage itself.
        try (InputStream in = getAssets().open("index.html")) {
            // https origin so localStorage counts as a normal, persistent site
            wv.loadDataWithBaseURL("https://sturqnet.local/", new String(readAll(in), "UTF-8"), "text/html", "UTF-8", null);
        } catch (Exception e) { throw new RuntimeException(e); }
    }

    private class Chrome extends WebChromeClient {
        @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
            if (pick != null) pick.onReceiveValue(null);
            pick = cb;
            // .pkt has no MIME type Android knows, so offer every file
            startActivityForResult(new Intent(Intent.ACTION_GET_CONTENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE), 1);
            return true;
        }
    }

    @Override protected void onActivityResult(int req, int res, Intent data) {
        if (req == 1 && pick != null) { pick.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data)); pick = null; }
    }

    // Back closes an open dialog first, like Escape in the browser.
    @Override public void onBackPressed() {
        wv.evaluateJavascript("(()=>{const d=document.querySelector('dialog[open]');if(d){d.close();return 1}return 0})()",
            r -> { if (!"1".equals(r)) finish(); });
    }

    @JavascriptInterface public String save(String name, String b64) throws Exception {
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, "application/octet-stream");
        Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (u == null) throw new Exception("cannot create file in Download");
        try (OutputStream o = getContentResolver().openOutputStream(u)) { o.write(Base64.decode(b64, Base64.DEFAULT)); }
        // Android renames on a clash ("x (1).pkt"), so report the name it really used
        try (Cursor c = getContentResolver().query(u, new String[] { MediaStore.MediaColumns.DISPLAY_NAME }, null, null, null)) {
            return "Download/" + (c != null && c.moveToFirst() ? c.getString(0) : name);
        }
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        byte[] buf = new byte[65536];
        for (int n; (n = in.read(buf)) > 0; ) o.write(buf, 0, n);
        return o.toByteArray();
    }
}
