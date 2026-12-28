package com.mediawall.screen;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.StatFs;
import android.text.TextUtils;
import android.util.Log;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.util.Enumeration;

/**
 * MediaWall 大屏播放端 Android 壳。
 * 启动首页为「点秀风格」设备信息卡片页（assets/info.html），
 * 点「进入大屏」后加载后台服务的 /screen?code=xxx 全屏播放。
 * 双击返回键：大屏页返回信息页，信息页退出应用。
 */
public class MainActivity extends Activity {
    private static final String TAG = "MediaWall";
    private static final String PREF = "mw_config";
    private static final String KEY_SERVER = "server";
    private static final String KEY_CODE = "code";
    private static final String KEY_DEVICE_CODE = "device_code";
    private static final String DEFAULT_SERVER = "http://192.168.1.100:8787";
    private static final String CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

    private FrameLayout root;
    private WebView webView;      // 大屏播放
    private WebView infoWebView;  // 启动信息页
    private LinearLayout configView;
    private LinearLayout errorView;
    private FrameLayout customVideoContainer;
    private View customVideoView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private EditText edtServer, edtCode;
    private String server = "", code = "";
    private String deviceCode = ""; // 本机唯一永久设备码，首次启动生成并永久保存
    private long lastBackAt = 0;
    private boolean inInfo = true;
    private boolean lastConnected = false;
    private boolean lastRegistered = false;
    private boolean lastDisabled = false;
    private String lastStateJson = "null";
    private final Handler handler = new Handler();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN, WindowManager.LayoutParams.FLAG_FULLSCREEN);

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        setContentView(root);

        buildWebView();
        buildInfoWebView();
        buildConfigView();
        buildErrorView();

        SharedPreferences sp = getSharedPreferences(PREF, Context.MODE_PRIVATE);
        server = sp.getString(KEY_SERVER, "");
        deviceCode = ensureDeviceCode(sp);
        code = deviceCode; // 大屏始终使用本机永久设备码
        edtServer.setText(server);
        edtCode.setText(code);
        showInfo();
        applyImmersive();
    }

    /** 生成并永久保存本机唯一设备码：MW-XXXX-XXXX（安全随机，首次生成后不再变化） */
    private String ensureDeviceCode(SharedPreferences sp) {
        String existing = sp.getString(KEY_DEVICE_CODE, "");
        if (existing != null && existing.matches("^MW-[A-Z2-9]{4}-[A-Z2-9]{4}$")) return existing;
        java.security.SecureRandom rnd = new java.security.SecureRandom();
        StringBuilder sb = new StringBuilder("MW-");
        for (int i = 0; i < 8; i++) {
            if (i == 4) sb.append('-');
            sb.append(CODE_CHARS.charAt(rnd.nextInt(CODE_CHARS.length())));
        }
        String generated = sb.toString();
        sp.edit().putString(KEY_DEVICE_CODE, generated).apply();
        Log.d(TAG, "generated permanent device code: " + generated);
        return generated;
    }

    /* ---------------- 信息页 WebView ---------------- */
    private void buildInfoWebView() {
        infoWebView = new WebView(this);
        infoWebView.setBackgroundColor(Color.parseColor("#071A3A"));
        WebSettings ws = infoWebView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setAllowFileAccess(true);
        ws.setAllowContentAccess(true);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        infoWebView.addJavascriptInterface(new NativeBridge(), "MediaWallNative");
        infoWebView.setWebViewClient(new WebViewClient());
        root.addView(infoWebView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private class NativeBridge {
        @JavascriptInterface
        public String getInfo() {
            try {
                JSONObject o = new JSONObject();
                o.put("server", server);
                o.put("code", code);
                o.put("deviceNo", code);
                o.put("merchant", "默认商户");
                o.put("appVersion", appVersion());
                o.put("h5Ver", "1.0");
                o.put("networkName", wifiName());
                o.put("ip", localIp());
                o.put("netConnected", isNetworkOnline());
                o.put("sysRes", sysResolution());
                o.put("webRes", infoWebView.getWidth() + "×" + infoWebView.getHeight());
                double[] st = storageGB();
                o.put("storageFreeGB", st[0]);
                o.put("storageTotalGB", st[1]);
                o.put("serverConnected", lastConnected);
                o.put("registered", lastRegistered);
                o.put("disabled", lastDisabled);
                return o.toString();
            } catch (Exception e) {
                Log.w(TAG, "getInfo err: " + e.getMessage());
                return "{}";
            }
        }

        @JavascriptInterface
        public String getState() { return lastStateJson; }

        @JavascriptInterface
        public boolean isConnected() { return lastConnected; }

        /** 后台线程拉取服务器连通状态与当前节目，回推给信息页 */
        @JavascriptInterface
        public void refreshAsync() {
            new Thread(() -> {
                boolean ok = false;
                String stateJson = "null";
                if (!TextUtils.isEmpty(server)) {
                    try {
                        String url = server + "/api/state" + (TextUtils.isEmpty(code) ? "" : "?code=" + code);
                        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
                        conn.setConnectTimeout(2500);
                        conn.setReadTimeout(2500);
                        conn.setRequestMethod("GET");
                        int rc = conn.getResponseCode();
                        if (rc == 200) {
                            BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), "UTF-8"));
                            StringBuilder sb = new StringBuilder();
                            String line;
                            while ((line = br.readLine()) != null) sb.append(line);
                            br.close();
                            String body = sb.toString();
                            JSONObject jo = new JSONObject(body);
                            ok = true;
                            lastRegistered = true;
                            lastDisabled = "停用".equals(jo.optString("status")) || jo.optBoolean("disabled");
                            stateJson = jo.toString();
                        } else if (rc == 404) {
                            ok = true; // 服务器在线但设备码尚未注册
                            lastRegistered = false;
                            lastDisabled = false;
                        }
                        conn.disconnect();
                    } catch (Exception e) {
                        Log.d(TAG, "state fetch: " + e.getMessage());
                    }
                }
                lastConnected = ok;
                lastStateJson = stateJson;
                final String s = stateJson;
                runOnUiThread(() -> {
                    try {
                        if (inInfo && infoWebView != null) {
                            infoWebView.evaluateJavascript("window.onNativeInfo && window.onNativeInfo(" + getInfo() + ")", null);
                            infoWebView.evaluateJavascript("window.onNativeState && window.onNativeState(" + s + ")", null);
                        }
                    } catch (Exception e) { Log.w(TAG, "eval err: " + e.getMessage()); }
                });
            }).start();
        }

        @JavascriptInterface
        public void enterScreen() {
            runOnUiThread(() -> {
                if (TextUtils.isEmpty(server)) { showInfo(); return; }
                loadScreen();
            });
        }

        @JavascriptInterface
        public void saveConfig(String s, String c) {
            runOnUiThread(() -> {
                String sv = s == null ? "" : s.trim();
                while (sv.endsWith("/")) sv = sv.substring(0, sv.length() - 1);
                if (!sv.startsWith("http://") && !sv.startsWith("https://")) sv = "http://" + sv;
                server = sv;
                code = deviceCode; // 永久设备码不可修改
                getSharedPreferences(PREF, Context.MODE_PRIVATE).edit()
                        .putString(KEY_SERVER, server).putString(KEY_CODE, code).apply();
                edtServer.setText(server);
                edtCode.setText(code);
                hideError();
                loadScreen();
            });
        }
    }

    private String appVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) { return "1.0.0"; }
    }

    private String wifiName() {
        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                WifiInfo wi = wm.getConnectionInfo();
                if (wi != null && wi.getSSID() != null) {
                    String ssid = wi.getSSID().replace("\"", "");
                    if (!ssid.equals("<unknown ssid>") && !ssid.isEmpty()) return ssid;
                }
            }
        } catch (Exception e) {}
        return "局域网";
    }

    private String localIp() {
        try {
            Enumeration<NetworkInterface> en = NetworkInterface.getNetworkInterfaces();
            while (en != null && en.hasMoreElements()) {
                NetworkInterface ni = en.nextElement();
                if (ni.isLoopback() || !ni.isUp()) continue;
                Enumeration<InetAddress> adds = ni.getInetAddresses();
                while (adds.hasMoreElements()) {
                    InetAddress a = adds.nextElement();
                    if (a instanceof Inet4Address && !a.isLoopbackAddress()) return a.getHostAddress();
                }
            }
        } catch (Exception e) {}
        return "--";
    }

    private boolean isNetworkOnline() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            NetworkInfo ni = cm != null ? cm.getActiveNetworkInfo() : null;
            return ni != null && ni.isConnected();
        } catch (Exception e) { return false; }
    }

    private String sysResolution() {
        android.util.DisplayMetrics dm = getResources().getDisplayMetrics();
        return dm.widthPixels + "×" + dm.heightPixels;
    }

    private double[] storageGB() {
        double free = 0, total = 0;
        try {
            StatFs sf = new StatFs(Environment.getDataDirectory().getPath());
            long bs = sf.getBlockSizeLong(), cnt = sf.getBlockCountLong(), avail = sf.getAvailableBlocksLong();
            total = cnt * bs / (1024.0 * 1024.0 * 1024.0);
            free = avail * bs / (1024.0 * 1024.0 * 1024.0);
        } catch (Exception e) {}
        if (total <= 0) { total = 64; free = 32; }
        return new double[]{free, total};
    }

    /* ---------------- 大屏播放 WebView ---------------- */
    private void buildWebView() {
        webView = new WebView(this);
        webView.setBackgroundColor(Color.BLACK);
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setAllowFileAccess(true);
        ws.setAllowContentAccess(true);
        ws.setMediaPlaybackRequiresUserGesture(false); // 允许视频自动播放
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        ws.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW); // 局域网 http 资源
        }
        ws.setUserAgentString(ws.getUserAgentString() + " MediaWallTV/1.0");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                return false;
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req != null && req.isForMainFrame()) {
                    Log.w(TAG, "load error: " + err.getDescription());
                    showError();
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback cb) {
                if (customVideoView != null) { cb.onCustomViewHidden(); return; }
                customVideoView = view;
                customViewCallback = cb;
                customVideoContainer = new FrameLayout(MainActivity.this);
                customVideoContainer.setBackgroundColor(Color.BLACK);
                customVideoContainer.addView(view, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                root.addView(customVideoContainer);
                applyImmersive();
            }
            @Override
            public void onHideCustomView() {
                if (customVideoContainer != null) {
                    root.removeView(customVideoContainer);
                    customVideoContainer = null;
                }
                customVideoView = null;
                if (customViewCallback != null) { customViewCallback.onCustomViewHidden(); customViewCallback = null; }
                applyImmersive();
            }
        });
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webView.setVisibility(View.GONE);
    }

    private void buildConfigView() {
        configView = new LinearLayout(this);
        configView.setOrientation(LinearLayout.VERTICAL);
        configView.setBackgroundColor(Color.parseColor("#0F172A"));
        configView.setPadding(dp(36), dp(28), dp(36), dp(28));
        TextView title = new TextView(this);
        title.setText(R.string.cfg_title);
        title.setTextColor(Color.WHITE);
        title.setTextSize(24);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        configView.addView(title);
        TextView hint = new TextView(this);
        hint.setText(R.string.cfg_hint);
        hint.setTextColor(Color.parseColor("#94A3B8"));
        hint.setTextSize(13);
        hint.setPadding(0, dp(4), 0, dp(20));
        configView.addView(hint);
        configView.addView(label(R.string.cfg_server));
        edtServer = input(DEFAULT_SERVER, "http://192.168.1.100:8787");
        configView.addView(edtServer, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        TextView help = new TextView(this);
        help.setText(R.string.cfg_help);
        help.setTextColor(Color.parseColor("#64748B"));
        help.setTextSize(11);
        help.setPadding(0, dp(4), 0, dp(14));
        configView.addView(help);
        configView.addView(label(R.string.cfg_code));
        edtCode = input("", "本机永久设备码");
        edtCode.setEnabled(false);
        edtCode.setFocusable(false);
        configView.addView(edtCode, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        TextView note = new TextView(this);
        note.setText(R.string.cfg_note);
        note.setTextColor(Color.parseColor("#94A3B8"));
        note.setTextSize(12);
        note.setPadding(0, dp(14), 0, dp(18));
        configView.addView(note);
        Button btn = new Button(this);
        btn.setText(R.string.cfg_enter);
        btn.setTextColor(Color.WHITE);
        btn.setBackgroundColor(Color.parseColor("#2563EB"));
        btn.setAllCaps(false);
        btn.setOnClickListener(v -> {
            String s = edtServer.getText().toString().trim();
            if (TextUtils.isEmpty(s)) { Toast.makeText(this, "请填写服务器地址", Toast.LENGTH_SHORT).show(); return; }
            while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
            if (!s.startsWith("http://") && !s.startsWith("https://")) s = "http://" + s;
            server = s;
            code = deviceCode; // 永久设备码不可修改
            getSharedPreferences(PREF, Context.MODE_PRIVATE).edit()
                    .putString(KEY_SERVER, server).putString(KEY_CODE, code).apply();
            hideError();
            loadScreen();
        });
        configView.addView(btn, new LinearLayout.LayoutParams(
                dp(200), ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(configView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        configView.setVisibility(View.GONE);
    }

    private TextView label(int res) {
        TextView t = new TextView(this);
        t.setText(res);
        t.setTextColor(Color.parseColor("#CBD5E1"));
        t.setTextSize(13);
        t.setPadding(0, 0, 0, dp(6));
        return t;
    }

    private EditText input(String text, String hint) {
        EditText e = new EditText(this);
        e.setText(text);
        e.setHint(hint);
        e.setTextColor(Color.WHITE);
        e.setHintTextColor(Color.parseColor("#64748B"));
        e.setBackgroundColor(Color.parseColor("#1E293B"));
        e.setPadding(dp(14), dp(12), dp(14), dp(12));
        e.setSingleLine(true);
        e.setTextSize(15);
        return e;
    }

    private void buildErrorView() {
        errorView = new LinearLayout(this);
        errorView.setOrientation(LinearLayout.VERTICAL);
        errorView.setGravity(Gravity.CENTER);
        errorView.setBackgroundColor(Color.parseColor("#080D18"));
        errorView.addView(labelCenter(R.string.err_title));
        TextView sub = new TextView(this);
        sub.setText("请确认后台服务已启动，且手机/电视与后台在同一网络");
        sub.setTextColor(Color.parseColor("#94A3B8"));
        sub.setTextSize(13);
        sub.setGravity(Gravity.CENTER);
        sub.setPadding(0, dp(8), 0, dp(24));
        errorView.addView(sub);
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER);
        Button retry = smallBtn(R.string.err_retry, v -> { hideError(); loadScreen(); });
        Button setting = smallBtn(R.string.err_settings, v -> showConfig());
        row.addView(retry);
        LinearLayout.LayoutParams sp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        sp.setMargins(dp(12), 0, 0, 0);
        row.addView(setting, sp);
        errorView.addView(row);
        root.addView(errorView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        errorView.setVisibility(View.GONE);
    }

    private TextView labelCenter(int res) {
        TextView t = new TextView(this);
        t.setText(res);
        t.setTextColor(Color.WHITE);
        t.setTextSize(20);
        t.setTypeface(null, android.graphics.Typeface.BOLD);
        t.setGravity(Gravity.CENTER);
        return t;
    }

    private Button smallBtn(int res, View.OnClickListener l) {
        Button b = new Button(this);
        b.setText(res);
        b.setTextColor(Color.WHITE);
        b.setBackgroundColor(Color.parseColor("#2563EB"));
        b.setAllCaps(false);
        b.setOnClickListener(l);
        return b;
    }

    private void loadScreen() {
        inInfo = false;
        configView.setVisibility(View.GONE);
        infoWebView.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
        String url = server + "/screen" + (TextUtils.isEmpty(code) ? "" : "?code=" + code);
        Log.d(TAG, "load " + url);
        hideError();
        webView.loadUrl(url);
    }

    private void showInfo() {
        inInfo = true;
        hideError();
        configView.setVisibility(View.GONE);
        webView.setVisibility(View.GONE);
        infoWebView.setVisibility(View.VISIBLE);
        infoWebView.loadUrl("file:///android_asset/info.html");
        applyImmersive();
        handler.postDelayed(() -> {
            if (inInfo) infoWebView.evaluateJavascript("window.MediaWallNative && window.MediaWallNative.refreshAsync()", null);
        }, 300);
    }

    private void showConfig() {
        hideError();
        edtServer.setText(server);
        edtCode.setText(code);
        configView.setVisibility(View.VISIBLE);
        infoWebView.setVisibility(View.GONE);
        webView.setVisibility(View.GONE);
        inInfo = false;
        applyImmersive();
    }

    private void showError() {
        if (!inInfo) errorView.setVisibility(View.VISIBLE);
        webView.setVisibility(View.GONE);
    }

    private void hideError() {
        if (errorView != null) errorView.setVisibility(View.GONE);
    }

    private int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density); }

    private void applyImmersive() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            getWindow().getDecorView().setSystemUiVisibility(flags);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyImmersive();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            long now = System.currentTimeMillis();
            if (inInfo) {
                // 信息页：双击返回退出应用
                if (now - lastBackAt < 1500) { finish(); }
                else { lastBackAt = now; Toast.makeText(this, "再按一次退出", Toast.LENGTH_SHORT).show(); }
                return true;
            }
            // 大屏页：双击返回信息页
            if (now - lastBackAt < 1500) { lastBackAt = now; showInfo(); }
            else { lastBackAt = now; Toast.makeText(this, "再按一次返回设备信息页", Toast.LENGTH_SHORT).show(); }
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        if (customVideoView != null) { root.removeView(customVideoView); customVideoView = null; }
        if (webView != null) { webView.destroy(); }
        if (infoWebView != null) { infoWebView.destroy(); }
        super.onDestroy();
    }
}
