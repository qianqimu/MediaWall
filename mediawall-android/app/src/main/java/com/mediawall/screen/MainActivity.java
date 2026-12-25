package com.mediawall.screen;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.text.TextUtils;
import android.util.Log;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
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

/**
 * MediaWall 大屏播放端 Android 壳。
 * 全屏横屏沉浸式 WebView，加载后台服务的 /screen?code=xxx。
 * 首次启动或双击返回键进入设置页，可配置服务器地址与设备码。
 */
public class MainActivity extends Activity {
    private static final String TAG = "MediaWall";
    private static final String PREF = "mw_config";
    private static final String KEY_SERVER = "server";
    private static final String KEY_CODE = "code";
    private static final String DEFAULT_SERVER = "http://192.168.1.100:8787";

    private FrameLayout root;
    private WebView webView;
    private LinearLayout configView;
    private LinearLayout errorView;
    private FrameLayout customVideoContainer;
    private View customVideoView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private EditText edtServer, edtCode;
    private String server = "", code = "";
    private long lastBackAt = 0;
    private boolean inConfig = false;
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
        buildConfigView();
        buildErrorView();

        SharedPreferences sp = getSharedPreferences(PREF, Context.MODE_PRIVATE);
        server = sp.getString(KEY_SERVER, "");
        code = sp.getString(KEY_CODE, "");
        if (TextUtils.isEmpty(server)) {
            showConfig();
        } else {
            edtServer.setText(server);
            edtCode.setText(code);
            loadScreen();
        }
        applyImmersive();
    }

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
    }

    private void buildConfigView() {
        configView = new LinearLayout(this);
        configView.setOrientation(LinearLayout.VERTICAL);
        configView.setBackgroundColor(Color.parseColor("#0F172A"));
        configView.setPadding(dp(36), dp(28), dp(36), dp(28));
        int pad = dp(12);

        TextView title = new TextView(this);
        title.setText(R.string.cfg_title);
        title.setTextColor(Color.WHITE);
        title.setTextSize(24);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        ((LinearLayout) configView).addView(title);

        TextView hint = new TextView(this);
        hint.setText(R.string.cfg_hint);
        hint.setTextColor(Color.parseColor("#94A3B8"));
        hint.setTextSize(13);
        hint.setPadding(0, dp(4), 0, dp(20));
        ((LinearLayout) configView).addView(hint);

        TextView lbServer = label(R.string.cfg_server);
        ((LinearLayout) configView).addView(lbServer);
        edtServer = input(DEFAULT_SERVER, "http://192.168.1.100:8787");
        ((LinearLayout) configView).addView(edtServer, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView help = new TextView(this);
        help.setText(R.string.cfg_help);
        help.setTextColor(Color.parseColor("#64748B"));
        help.setTextSize(11);
        help.setPadding(0, dp(4), 0, dp(14));
        ((LinearLayout) configView).addView(help);

        TextView lbCode = label(R.string.cfg_code);
        ((LinearLayout) configView).addView(lbCode);
        edtCode = input("", "留空则自动申领设备码（推荐）");
        ((LinearLayout) configView).addView(edtCode, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView note = new TextView(this);
        note.setText(R.string.cfg_note);
        note.setTextColor(Color.parseColor("#94A3B8"));
        note.setTextSize(12);
        note.setPadding(0, dp(14), 0, dp(18));
        ((LinearLayout) configView).addView(note);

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
            code = edtCode.getText().toString().trim();
            getSharedPreferences(PREF, Context.MODE_PRIVATE).edit()
                    .putString(KEY_SERVER, server).putString(KEY_CODE, code).apply();
            hideError();
            loadScreen();
        });
        ((LinearLayout) configView).addView(btn, new LinearLayout.LayoutParams(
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
        ((LinearLayout) errorView).addView(labelCenter(R.string.err_title));
        TextView sub = new TextView(this);
        sub.setText("请确认后台服务已启动，且手机/电视与后台在同一网络");
        sub.setTextColor(Color.parseColor("#94A3B8"));
        sub.setTextSize(13);
        sub.setGravity(Gravity.CENTER);
        sub.setPadding(0, dp(8), 0, dp(24));
        ((LinearLayout) errorView).addView(sub);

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
        ((LinearLayout) errorView).addView(row);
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
        inConfig = false;
        configView.setVisibility(View.GONE);
        String url = server + "/screen" + (TextUtils.isEmpty(code) ? "" : "?code=" + code);
        Log.d(TAG, "load " + url);
        hideError();
        webView.loadUrl(url);
    }

    private void showConfig() {
        inConfig = true;
        hideError();
        edtServer.setText(server);
        edtCode.setText(code);
        configView.setVisibility(View.VISIBLE);
        webView.setVisibility(View.GONE);
        applyImmersive();
    }

    private void showError() {
        if (inConfig) return;
        errorView.setVisibility(View.VISIBLE);
        webView.setVisibility(View.GONE);
    }

    private void hideError() {
        if (errorView != null) errorView.setVisibility(View.GONE);
        if (webView != null) webView.setVisibility(View.VISIBLE);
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
            if (inConfig) {
                // 设置页：双击返回退出应用
                if (now - lastBackAt < 1500) { finish(); }
                else { lastBackAt = now; Toast.makeText(this, "再按一次退出", Toast.LENGTH_SHORT).show(); }
                return true;
            }
            // 大屏页：双击返回进入设置
            if (now - lastBackAt < 1500) { lastBackAt = now; showConfig(); }
            else { lastBackAt = now; Toast.makeText(this, "再按一次进入设置", Toast.LENGTH_SHORT).show(); }
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        if (customVideoView != null) { root.removeView(customVideoView); customVideoView = null; }
        if (webView != null) { webView.destroy(); }
        super.onDestroy();
    }
}
