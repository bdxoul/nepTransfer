package com.buddyapps.neptransfer;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;

import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * nepTransfer for Android: a thin front end for the nepTransfer server running in Termux.
 * Share any file to "nepTransfer link" -> the file is copied to Download/nepTransfer,
 * Termux starts the server + public tunnel if needed, and the link comes back here.
 */
public class MainActivity extends Activity {

    static final String TERMUX = "com.termux";
    static final String HOME = "/data/data/com.termux/files/home";
    static final String BASH = "/data/data/com.termux/files/usr/bin/bash";
    static final String PERM = "com.termux.permission.RUN_COMMAND";
    static final String FDROID_TERMUX = "https://f-droid.org/packages/com.termux/";
    static final String FDROID_TERMUX_API = "https://f-droid.org/packages/com.termux.api/";
    static final String TERMUX_API = "com.termux.api";
    static final String LOCAL = "http://127.0.0.1:3000";
    static final String RELEASES_API = "https://api.github.com/repos/bdxoul/nepTransfer/releases/latest";
    static final String ACTION_INSTALL_STATUS = "com.buddyapps.neptransfer.INSTALL_STATUS";
    static final String SETUP_CMD = "mkdir -p ~/.termux && grep -q '^allow-external-apps' ~/.termux/termux.properties 2>/dev/null || echo 'allow-external-apps = true' >> ~/.termux/termux.properties; termux-reload-settings";

    static final int C_BG = 0xFF111110, C_SURFACE = 0xFF191918, C_LINE = 0xFF2E2E2C, C_TEXT = 0xFFEDEDEB,
            C_MUTED = 0xFF9A9A95, C_ACCENT = 0xFFFF6A3D, C_INK = 0xFF1A0D08, C_ERR = 0xFFFF5F56, C_OK = 0xFF4CC38A;

    static final String[] EXPIRE_LABELS = {"Never", "1 hour", "1 day", "7 days", "30 days"};
    static final String[] EXPIRE_VALUES = {"", "1h", "1d", "7d", "30d"};
    static final String[] MAX_LABELS = {"Unlimited", "1 download", "3 downloads", "10 downloads", "50 downloads"};
    static final String[] MAX_VALUES = {"", "1", "3", "10", "50"};

    static final int REQ_PICK = 11, REQ_PERM = 12;
    static int requestSeq = 100;

    final Handler ui = new Handler(Looper.getMainLooper());
    final List<Uri> pending = new ArrayList<>();
    String publicUrl = "";
    String lastLink = "";
    String waitingFor = null; // which command we are waiting on
    boolean needsRecheck = false;

    TextView statusText, filesText, resultLink, resultInfo, msg;
    Button startBtn, stopBtn, createBtn, pickBtn;
    EditText titleIn, passIn;
    Spinner expireIn, maxIn;
    ProgressBar progress;
    LinearLayout resultCard, setupCard, updateCard;
    TextView versionText;
    LinearLayout batteryTip, notifyTip, inboxList;
    EditText textIn;
    CheckBox stripIn;
    TextView inboxStatus;
    boolean resumed = false;
    boolean createInboxAfterStart = false;
    final Runnable inboxPoll = new Runnable() {
        @Override public void run() {
            if (!resumed) return;
            loadInbox();
            ui.postDelayed(this, 8000);
        }
    };

    // ---------------------------------------------------------------- lifecycle

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().setStatusBarColor(C_BG);
        getWindow().setNavigationBarColor(C_BG);
        buildUi();
        handleIntent(getIntent());
        if (checkSetup()) refreshStatus();
        long last = getSharedPreferences("nep", MODE_PRIVATE).getLong("lastUpdateCheck", 0);
        if (System.currentTimeMillis() - last > 12 * 3600 * 1000L) checkForUpdate(false);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    /** Hide the battery tip once Termux is Unrestricted, or after the user dismisses it. */
    void updateBatteryTip() {
        if (batteryTip == null) return;
        boolean dismissed = getSharedPreferences("nep", MODE_PRIVATE).getBoolean("batteryTipDismissed", false);
        boolean unrestricted = false;
        try {
            android.os.PowerManager pm = (android.os.PowerManager) getSystemService(Context.POWER_SERVICE);
            unrestricted = pm.isIgnoringBatteryOptimizations(TERMUX);
        } catch (Exception ignored) { }
        batteryTip.setVisibility(dismissed || unrestricted ? View.GONE : View.VISIBLE);
    }

    @Override
    protected void onPause() {
        super.onPause();
        resumed = false;
        ui.removeCallbacks(inboxPoll);
    }

    /** Termux:API is what shows "someone downloaded your file" notifications. */
    void updateNotifyTip() {
        if (notifyTip == null) return;
        boolean dismissed = getSharedPreferences("nep", MODE_PRIVATE).getBoolean("notifyTipDismissed", false);
        boolean have = false;
        try { getPackageManager().getPackageInfo(TERMUX_API, 0); have = true; } catch (Exception ignored) { }
        notifyTip.setVisibility(dismissed || have ? View.GONE : View.VISIBLE);
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        ui.removeCallbacks(inboxPoll);
        ui.post(inboxPoll);
        updateNotifyTip();
        updateBatteryTip();
        // Only re-check after returning from the permission prompt or Termux setup.
        if (needsRecheck && checkSetup()) { needsRecheck = false; refreshStatus(); }
    }

    void handleIntent(Intent intent) {
        if (intent == null) return;
        if (ACTION_INSTALL_STATUS.equals(intent.getAction())) { onInstallStatus(intent); return; }
        Bundle result = intent.getBundleExtra("result");
        if (result != null) {
            onTermuxResult(intent.getStringExtra("nep_cmd"), result);
            return;
        }
        String action = intent.getAction();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            CharSequence shared = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (u != null) { pending.clear(); pending.add(u); }
            else if (shared != null && textIn != null) { pending.clear(); textIn.setText(shared); }
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) { pending.clear(); pending.addAll(list); }
        } else {
            return;
        }
        intent.setAction(Intent.ACTION_MAIN); // handle once
        showPending();
    }

    // ---------------------------------------------------------------- UI

    int dp(float v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    GradientDrawable box(int fill, int stroke) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(dp(6));
        if (stroke != 0) g.setStroke(dp(1), stroke);
        return g;
    }

    TextView text(String s, float sp, int color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setLineSpacing(0, 1.15f);
        return t;
    }

    TextView label(String s) {
        TextView t = text(s, 13, C_MUTED);
        t.setPadding(0, dp(14), 0, dp(6));
        return t;
    }

    TextView heading(String s) {
        TextView t = text(s.toUpperCase(Locale.ROOT), 12, C_MUTED);
        t.setLetterSpacing(0.06f);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, 0, 0, dp(10));
        return t;
    }

    Button button(String s, boolean primary) {
        Button b = new Button(this);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextSize(14);
        b.setTextColor(primary ? C_INK : C_TEXT);
        b.setBackground(primary ? box(C_ACCENT, 0) : box(C_SURFACE, 0xFF3D3D3A));
        b.setPadding(dp(14), 0, dp(14), 0);
        b.setMinHeight(dp(42));
        b.setMinimumHeight(dp(42));
        b.setStateListAnimator(null);
        return b;
    }

    EditText input(String hint, boolean password) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setHintTextColor(0xFF6E6E69);
        e.setTextColor(C_TEXT);
        e.setTextSize(15);
        e.setSingleLine(true);
        e.setBackground(box(C_BG, 0xFF3D3D3A));
        e.setPadding(dp(12), dp(10), dp(12), dp(10));
        if (password) e.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        return e;
    }

    Spinner spinner(String[] items, int sel) {
        Spinner s = new Spinner(this, Spinner.MODE_DROPDOWN);
        ArrayAdapter<String> a = new ArrayAdapter<String>(this, android.R.layout.simple_spinner_item, items) {
            @Override public View getView(int p, View v, ViewGroup g) {
                TextView t = (TextView) super.getView(p, v, g);
                t.setTextColor(C_TEXT);
                t.setTextSize(15);
                return t;
            }
        };
        a.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        s.setAdapter(a);
        s.setSelection(sel);
        s.setBackground(box(C_BG, 0xFF3D3D3A));
        s.setPadding(dp(6), dp(4), dp(6), dp(4));
        s.setPopupBackgroundDrawable(box(C_SURFACE, C_LINE));
        return s;
    }

    LinearLayout card() {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackground(box(C_SURFACE, C_LINE));
        c.setPadding(dp(16), dp(16), dp(16), dp(16));
        return c;
    }

    LinearLayout row() {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.HORIZONTAL);
        r.setGravity(Gravity.CENTER_VERTICAL);
        return r;
    }

    LinearLayout.LayoutParams wrap(int leftMarginDp, int topMarginDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.leftMargin = dp(leftMarginDp);
        lp.topMargin = dp(topMarginDp);
        return lp;
    }

    LinearLayout.LayoutParams fill(int topMarginDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(topMarginDp);
        return lp;
    }

    void buildUi() {
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(C_BG);
        scroll.setFillViewport(true);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(18), dp(22), dp(18), dp(28));
        scroll.addView(root);

        // header
        LinearLayout head = row();
        View dot = new View(this);
        dot.setBackground(box(C_ACCENT, 0));
        head.addView(dot, new LinearLayout.LayoutParams(dp(12), dp(12)));
        TextView brand = text("nepTransfer", 22, C_TEXT);
        brand.setTypeface(Typeface.DEFAULT_BOLD);
        head.addView(brand, wrap(10, 0));
        root.addView(head);
        TextView sub = text("Share files from this phone with a link.", 14, C_MUTED);
        sub.setPadding(0, dp(4), 0, 0);
        root.addView(sub);

        // setup card (hidden unless something is missing)
        setupCard = card();
        setupCard.setVisibility(View.GONE);
        root.addView(setupCard, fill(18));

        // server card
        LinearLayout server = card();
        server.addView(heading("Server"));
        statusText = text("Checking…", 14, C_TEXT);
        statusText.setTextIsSelectable(true);
        server.addView(statusText);
        LinearLayout srow = row();
        startBtn = button("Start", true);
        stopBtn = button("Stop", false);
        Button refresh = button("Refresh", false);
        srow.addView(startBtn, wrap(0, 0));
        srow.addView(stopBtn, wrap(8, 0));
        srow.addView(refresh, wrap(8, 0));
        server.addView(srow, fill(12));
        startBtn.setOnClickListener(v -> runNep("start", "node nep.js start", "Starting server and public link…"));
        stopBtn.setOnClickListener(v -> runNep("stop", "node nep.js stop", "Stopping…"));
        refresh.setOnClickListener(v -> refreshStatus());
        batteryTip = new LinearLayout(this);
        batteryTip.setOrientation(LinearLayout.VERTICAL);
        TextView keep = text("Links stop working if Android closes Termux in the background. Set Termux's battery use to Unrestricted (and allow auto-start / background activity if your phone has it).", 13, C_MUTED);
        batteryTip.addView(keep, fill(14));
        LinearLayout brow = row();
        Button battery = button("Termux battery settings", false);
        Button dismiss = button("Dismiss", false);
        brow.addView(battery, wrap(0, 0));
        brow.addView(dismiss, wrap(8, 0));
        batteryTip.addView(brow, fill(8));
        server.addView(batteryTip, fill(0));
        battery.setOnClickListener(v -> {
            try {
                startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + TERMUX)));
                toast("Open Battery → Unrestricted");
            } catch (Exception e) { toast("Open Settings → Apps → Termux → Battery"); }
        });
        dismiss.setOnClickListener(v -> {
            getSharedPreferences("nep", MODE_PRIVATE).edit().putBoolean("batteryTipDismissed", true).apply();
            updateBatteryTip();
        });
        updateBatteryTip();
        notifyTip = new LinearLayout(this);
        notifyTip.setOrientation(LinearLayout.VERTICAL);
        notifyTip.addView(text("Get a notification when someone downloads your file or sends you one: install the Termux:API app from F-Droid (free).", 13, C_MUTED), fill(14));
        LinearLayout nrow = row();
        Button getApi = button("Get Termux:API", false);
        Button ndismiss = button("Dismiss", false);
        nrow.addView(getApi, wrap(0, 0));
        nrow.addView(ndismiss, wrap(8, 0));
        notifyTip.addView(nrow, fill(8));
        server.addView(notifyTip, fill(0));
        getApi.setOnClickListener(v -> openUrl(FDROID_TERMUX_API));
        ndismiss.setOnClickListener(v -> {
            getSharedPreferences("nep", MODE_PRIVATE).edit().putBoolean("notifyTipDismissed", true).apply();
            updateNotifyTip();
        });
        updateNotifyTip();
        root.addView(server, fill(18));

        // share card
        LinearLayout share = card();
        share.addView(heading("Share files"));
        filesText = text("Share a file to “nepTransfer link” from any app, or pick files here.", 14, C_MUTED);
        share.addView(filesText);
        pickBtn = button("Pick files", false);
        share.addView(pickBtn, wrap(0, 12));
        pickBtn.setOnClickListener(v -> {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("*/*");
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            startActivityForResult(i, REQ_PICK);
        });

        share.addView(label("…or share text instead"));
        textIn = input("Type or paste a note, address, snippet…", false);
        textIn.setSingleLine(false);
        textIn.setMinLines(3);
        textIn.setMaxLines(8);
        textIn.setGravity(Gravity.TOP);
        textIn.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        share.addView(textIn, fill(0));
        textIn.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence c, int a, int b, int d) { }
            @Override public void onTextChanged(CharSequence c, int a, int b, int d) { }
            @Override public void afterTextChanged(android.text.Editable e) { showPending(); }
        });

        share.addView(label("Link title (optional)"));
        titleIn = input("e.g. Holiday photos", false);
        share.addView(titleIn, fill(0));
        share.addView(label("Password (optional)"));
        passIn = input("Leave empty for no password", true);
        share.addView(passIn, fill(0));
        share.addView(label("Expires"));
        expireIn = spinner(EXPIRE_LABELS, 2);
        share.addView(expireIn, fill(0));
        share.addView(label("Download limit"));
        maxIn = spinner(MAX_LABELS, 0);
        share.addView(maxIn, fill(0));
        stripIn = new CheckBox(this);
        stripIn.setText("Remove photo location & camera info");
        stripIn.setTextColor(C_TEXT);
        stripIn.setTextSize(14);
        stripIn.setChecked(getSharedPreferences("nep", MODE_PRIVATE).getBoolean("strip", true));
        stripIn.setButtonTintList(android.content.res.ColorStateList.valueOf(C_ACCENT));
        stripIn.setOnCheckedChangeListener((b, on) -> getSharedPreferences("nep", MODE_PRIVATE).edit().putBoolean("strip", on).apply());
        share.addView(stripIn, fill(12));
        TextView stripHint = text("GPS, camera model and dates are removed from shared JPEG, PNG and WebP photos. Your originals stay as they are.", 12, 0xFF6E6E69);
        share.addView(stripHint, fill(0));

        createBtn = button("Create link", true);
        createBtn.setEnabled(false);
        createBtn.setAlpha(0.5f);
        share.addView(createBtn, fill(16));
        createBtn.setOnClickListener(v -> createLink());

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setVisibility(View.GONE);
        progress.getProgressDrawable().setTint(C_ACCENT);
        share.addView(progress, fill(12));
        msg = text("", 13, C_MUTED);
        share.addView(msg, fill(6));
        root.addView(share, fill(18));

        // result card
        resultCard = card();
        resultCard.setVisibility(View.GONE);
        resultCard.addView(heading("Your link"));
        resultLink = text("", 15, C_TEXT);
        resultLink.setTypeface(Typeface.MONOSPACE);
        resultLink.setTextIsSelectable(true);
        resultLink.setBackground(box(C_BG, C_LINE));
        resultLink.setPadding(dp(10), dp(10), dp(10), dp(10));
        resultCard.addView(resultLink, fill(0));
        resultInfo = text("", 13, C_MUTED);
        resultCard.addView(resultInfo, fill(8));
        LinearLayout rrow = row();
        Button copy = button("Copy", true);
        Button send = button("Share", false);
        Button open = button("Open", false);
        rrow.addView(copy, wrap(0, 0));
        rrow.addView(send, wrap(8, 0));
        rrow.addView(open, wrap(8, 0));
        resultCard.addView(rrow, fill(12));
        copy.setOnClickListener(v -> copy(lastLink));
        send.setOnClickListener(v -> {
            Intent i = new Intent(Intent.ACTION_SEND);
            i.setType("text/plain");
            i.putExtra(Intent.EXTRA_TEXT, lastLink);
            startActivity(Intent.createChooser(i, "Send link"));
        });
        open.setOnClickListener(v -> openUrl(lastLink));
        root.addView(resultCard, fill(18));

        // inbox card
        LinearLayout inbox = card();
        inbox.addView(heading("Inbox"));
        inboxStatus = text("Let others send files to this phone. You accept or reject each file.", 14, C_MUTED);
        inbox.addView(inboxStatus);
        Button newInbox = button("Create receive link", false);
        inbox.addView(newInbox, wrap(0, 12));
        newInbox.setOnClickListener(v -> createInbox());
        inboxList = new LinearLayout(this);
        inboxList.setOrientation(LinearLayout.VERTICAL);
        inbox.addView(inboxList, fill(4));
        root.addView(inbox, fill(18));

        // more
        Button host = button("Open Host page (stats, encryption, manage links)", false);
        root.addView(host, fill(18));
        host.setOnClickListener(v -> openUrl("http://localhost:3000/host"));

        updateCard = card();
        updateCard.setVisibility(View.GONE);
        root.addView(updateCard, fill(18));

        Button check = button("Check for updates", false);
        root.addView(check, fill(10));
        check.setOnClickListener(v -> checkForUpdate(true));
        versionText = text("Version " + myVersion(), 12, 0xFF6E6E69);
        versionText.setGravity(Gravity.CENTER);
        root.addView(versionText, fill(14));

        TextView foot = text("Free & open source under the GNU GPL v3 · github.com/bdxoul/nepTransfer", 12, 0xFF6E6E69);
        foot.setGravity(Gravity.CENTER);
        foot.setPadding(0, dp(24), 0, 0);
        foot.setOnClickListener(v -> openUrl("https://github.com/bdxoul/nepTransfer"));
        root.addView(foot, fill(0));

        final int padTop = dp(22), padBottom = dp(28);
        scroll.setOnApplyWindowInsetsListener((v, insets) -> {
            root.setPadding(dp(18), padTop + insets.getSystemWindowInsetTop(), dp(18), padBottom + insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(scroll);
    }

    void openUrl(String u) {
        if (u == null || u.isEmpty()) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(u))); }
        catch (Exception e) { toast("No browser found"); }
    }

    void copy(String s) {
        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        cm.setPrimaryClip(ClipData.newPlainText("nepTransfer link", s));
        toast("Link copied");
    }

    void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }

    void setMsg(String s, int color) {
        msg.setText(s);
        msg.setTextColor(color);
    }

    boolean hasText() { return textIn != null && textIn.getText().toString().trim().length() > 0; }

    void showPending() {
        if (pending.isEmpty()) {
            filesText.setText("Share a file to “nepTransfer link” from any app, or pick files here.");
            filesText.setTextColor(C_MUTED);
            boolean t = hasText();
            createBtn.setText(t ? "Create text link" : "Create link");
            createBtn.setEnabled(t);
            createBtn.setAlpha(t ? 1f : 0.5f);
            return;
        }
        createBtn.setText("Create link");
        StringBuilder sb = new StringBuilder();
        long total = 0;
        int n = 0;
        for (Uri u : pending) {
            String[] info = nameAndSize(u);
            if (n < 6) sb.append("• ").append(info[0]).append("  (").append(human(Long.parseLong(info[1]))).append(")\n");
            total += Math.max(0, Long.parseLong(info[1]));
            n++;
        }
        if (n > 6) sb.append("+ ").append(n - 6).append(" more\n");
        sb.append(n).append(n == 1 ? " file, " : " files, ").append(human(total));
        filesText.setText(sb.toString());
        filesText.setTextColor(C_TEXT);
        createBtn.setEnabled(true);
        createBtn.setAlpha(1f);
        resultCard.setVisibility(View.GONE);
        setMsg("", C_MUTED);
    }

    static String human(long n) {
        if (n < 0) return "?";
        String[] u = {"B", "KB", "MB", "GB", "TB"};
        double v = n;
        int i = 0;
        while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
        return i == 0 ? (n + " B") : String.format(Locale.ROOT, v < 10 ? "%.1f %s" : "%.0f %s", v, u[i]);
    }

    String[] nameAndSize(Uri u) {
        String name = null;
        long size = -1;
        try (Cursor c = getContentResolver().query(u, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                if (!c.isNull(0)) name = c.getString(0);
                if (!c.isNull(1)) size = c.getLong(1);
            }
        } catch (Exception ignored) { }
        if (name == null) name = u.getLastPathSegment();
        if (name == null || name.isEmpty()) name = "file";
        name = name.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_");
        return new String[]{name, String.valueOf(size)};
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != REQ_PICK || res != RESULT_OK || data == null) return;
        pending.clear();
        if (data.getClipData() != null) {
            for (int i = 0; i < data.getClipData().getItemCount(); i++) pending.add(data.getClipData().getItemAt(i).getUri());
        } else if (data.getData() != null) {
            pending.add(data.getData());
        }
        showPending();
    }

    // ---------------------------------------------------------------- auto update (GitHub releases)

    String myVersion() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; }
        catch (Exception e) { return "?"; }
    }

    /** Compares "1.2.10" style versions (a leading "v" is ignored). */
    static int compareVersions(String a, String b) {
        String[] x = a.replaceFirst("^[vV]", "").split("[.\\-+]");
        String[] y = b.replaceFirst("^[vV]", "").split("[.\\-+]");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int p = i < x.length ? num(x[i]) : 0, q = i < y.length ? num(y[i]) : 0;
            if (p != q) return p < q ? -1 : 1;
        }
        return 0;
    }
    static int num(String s) { try { return Integer.parseInt(s.replaceAll("\\D.*", "")); } catch (Exception e) { return 0; } }

    void checkForUpdate(boolean manual) {
        if (manual) toast("Checking for updates…");
        new Thread(() -> {
            try {
                java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(RELEASES_API).openConnection();
                c.setRequestProperty("Accept", "application/vnd.github+json");
                c.setRequestProperty("User-Agent", "nepTransfer-android");
                c.setConnectTimeout(10000);
                c.setReadTimeout(15000);
                if (c.getResponseCode() != 200) throw new Exception("GitHub answered " + c.getResponseCode());
                StringBuilder sb = new StringBuilder();
                try (java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(c.getInputStream(), "UTF-8"))) {
                    String line; while ((line = r.readLine()) != null) sb.append(line);
                }
                org.json.JSONObject rel = new org.json.JSONObject(sb.toString());
                String tag = rel.optString("tag_name", "");
                String notes = rel.optString("body", "");
                String apkUrl = null;
                long apkSize = 0;
                org.json.JSONArray assets = rel.optJSONArray("assets");
                for (int i = 0; assets != null && i < assets.length(); i++) {
                    org.json.JSONObject a = assets.getJSONObject(i);
                    if (a.optString("name").toLowerCase(Locale.ROOT).endsWith(".apk")) {
                        apkUrl = a.optString("browser_download_url");
                        apkSize = a.optLong("size");
                        break;
                    }
                }
                getSharedPreferences("nep", MODE_PRIVATE).edit().putLong("lastUpdateCheck", System.currentTimeMillis()).apply();
                final String fTag = tag, fUrl = apkUrl, fNotes = notes;
                final long fSize = apkSize;
                ui.post(() -> {
                    if (!tag.isEmpty() && fUrl != null && compareVersions(myVersion(), fTag) < 0) showUpdate(fTag, fUrl, fSize, fNotes);
                    else if (manual) toast("You have the latest version (" + myVersion() + ")");
                });
            } catch (Exception e) {
                if (manual) ui.post(() -> toast("Update check failed: " + e.getMessage()));
            }
        }).start();
    }

    void showUpdate(String tag, String url, long size, String notes) {
        updateCard.removeAllViews();
        updateCard.setVisibility(View.VISIBLE);
        updateCard.setBackground(box(C_SURFACE, C_ACCENT));
        TextView t = text("Update available: " + tag, 16, C_TEXT);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        updateCard.addView(t);
        String n = notes.length() > 600 ? notes.substring(0, 600) + "…" : notes;
        updateCard.addView(text("You have " + myVersion() + (size > 0 ? " · download " + human(size) : "") + (n.isEmpty() ? "" : "\n\n" + n), 13, C_MUTED), fill(6));
        final ProgressBar bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.getProgressDrawable().setTint(C_ACCENT);
        bar.setVisibility(View.GONE);
        LinearLayout r = row();
        Button go = button("Download & install", true);
        Button later = button("Later", false);
        r.addView(go, wrap(0, 0));
        r.addView(later, wrap(8, 0));
        updateCard.addView(r, fill(12));
        updateCard.addView(bar, fill(10));
        later.setOnClickListener(v -> updateCard.setVisibility(View.GONE));
        go.setOnClickListener(v -> {
            if (!getPackageManager().canRequestPackageInstalls()) {
                toast("Allow nepTransfer to install updates, then tap again");
                startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
                return;
            }
            go.setEnabled(false);
            bar.setVisibility(View.VISIBLE);
            downloadAndInstall(url, bar, go);
        });
    }

    void downloadAndInstall(String url, ProgressBar bar, Button go) {
        new Thread(() -> {
            android.content.pm.PackageInstaller.Session session = null;
            try {
                java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                c.setInstanceFollowRedirects(true);
                c.setRequestProperty("User-Agent", "nepTransfer-android");
                c.setConnectTimeout(15000);
                c.setReadTimeout(30000);
                // GitHub redirects to its CDN on another host; follow manually if needed
                int code = c.getResponseCode();
                for (int i = 0; i < 5 && code / 100 == 3; i++) {
                    String loc = c.getHeaderField("Location");
                    c.disconnect();
                    c = (java.net.HttpURLConnection) new java.net.URL(loc).openConnection();
                    c.setRequestProperty("User-Agent", "nepTransfer-android");
                    code = c.getResponseCode();
                }
                if (code != 200) throw new Exception("download failed (" + code + ")");
                long total = c.getContentLengthLong();
                android.content.pm.PackageInstaller pi = getPackageManager().getPackageInstaller();
                android.content.pm.PackageInstaller.SessionParams params =
                        new android.content.pm.PackageInstaller.SessionParams(android.content.pm.PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(getPackageName());
                int id = pi.createSession(params);
                session = pi.openSession(id);
                try (InputStream in = c.getInputStream(); OutputStream out = session.openWrite("update.apk", 0, total)) {
                    byte[] buf = new byte[128 * 1024];
                    long done = 0;
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        done += n;
                        final int pct = total > 0 ? (int) (done * 100 / total) : 0;
                        ui.post(() -> bar.setProgress(pct));
                    }
                    session.fsync(out);
                }
                Intent status = new Intent(this, MainActivity.class).setAction(ACTION_INSTALL_STATUS)
                        .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                session.commit(PendingIntent.getActivity(this, 7, status, flags).getIntentSender());
                session.close();
            } catch (Exception e) {
                if (session != null) session.abandon();
                ui.post(() -> {
                    go.setEnabled(true);
                    bar.setVisibility(View.GONE);
                    toast("Update failed: " + e.getMessage());
                });
            }
        }).start();
    }

    void onInstallStatus(Intent intent) {
        int st = intent.getIntExtra(android.content.pm.PackageInstaller.EXTRA_STATUS, -999);
        if (st == android.content.pm.PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) startActivity(confirm);
        } else if (st == android.content.pm.PackageInstaller.STATUS_SUCCESS) {
            toast("Updated");
        } else {
            String m = intent.getStringExtra(android.content.pm.PackageInstaller.EXTRA_STATUS_MESSAGE);
            toast("Update not installed" + (m == null ? "" : ": " + m));
            if (updateCard != null) updateCard.setVisibility(View.GONE);
        }
    }

    // ---------------------------------------------------------------- setup checks

    boolean termuxInstalled() {
        try { getPackageManager().getPackageInfo(TERMUX, 0); return true; }
        catch (PackageManager.NameNotFoundException e) { return false; }
    }

    boolean checkSetup() {
        setupCard.removeAllViews();
        if (!termuxInstalled()) {
            showSetup("Termux is needed",
                    "nepTransfer runs its server inside Termux (free, open source).\n\n"
                            + "1. Install Termux from F-Droid. Don't use the Play Store version; it is outdated and won't work.\n"
                            + "2. Open Termux once.\n"
                            + "3. Come back here and the app will help with the rest.",
                    "Get Termux on F-Droid", v -> {
                        needsRecheck = true;
                        openUrl(FDROID_TERMUX);
                    });
            Button copyLink = button("Copy F-Droid link", false);
            copyLink.setOnClickListener(v -> copy(FDROID_TERMUX));
            setupCard.addView(copyLink, wrap(0, 8));
            return false;
        }
        if (checkSelfPermission(PERM) != PackageManager.PERMISSION_GRANTED) {
            showSetup("Allow running commands in Termux",
                    "nepTransfer asks Termux to start the server and create links. Android will ask you to allow this once.",
                    "Allow", v -> requestPermissions(new String[]{PERM}, REQ_PERM));
            return false;
        }
        setupCard.setVisibility(View.GONE);
        return true;
    }

    void showSetup(String title, String body, String action, View.OnClickListener l) {
        setupCard.setVisibility(View.VISIBLE);
        setupCard.setBackground(box(C_SURFACE, C_ACCENT));
        TextView t = text(title, 16, C_TEXT);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        setupCard.addView(t);
        setupCard.addView(text(body, 14, C_MUTED), fill(6));
        Button b = button(action, true);
        b.setOnClickListener(l);
        setupCard.addView(b, wrap(0, 12));
    }

    void showTermuxSettingHelp(String detail) {
        setupCard.removeAllViews();
        showSetup("One-time Termux setting",
                "Termux must allow other apps to run commands. Open Termux, paste the copied command and press Enter. "
                        + "nepTransfer must also be installed in Termux at ~/nepTransfer (see README)."
                        + (detail == null || detail.isEmpty() ? "" : "\n\nTermux said: " + detail),
                "Copy command & open Termux", v -> {
                    needsRecheck = true;
                    copy(SETUP_CMD);
                    Intent i = getPackageManager().getLaunchIntentForPackage(TERMUX);
                    if (i != null) startActivity(i);
                });
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] results) {
        super.onRequestPermissionsResult(req, perms, results);
        if (req == REQ_PERM && checkSetup()) refreshStatus();
    }

    // ---------------------------------------------------------------- Termux bridge

    static String q(String s) { return "'" + s.replace("'", "'\\''") + "'"; }

    void runNep(String tag, String script, String busyText) {
        if (!checkSetup()) return;
        String full = "cd ~/nepTransfer 2>/dev/null || { echo NEP_NOT_INSTALLED; exit 3; }\n" + script;
        Intent result = new Intent(this, MainActivity.class);
        result.putExtra("nep_cmd", tag);
        result.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_ONE_SHOT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        PendingIntent pi = PendingIntent.getActivity(this, requestSeq++, result, flags);

        Intent run = new Intent();
        run.setClassName(TERMUX, "com.termux.app.RunCommandService");
        run.setAction("com.termux.RUN_COMMAND");
        run.putExtra("com.termux.RUN_COMMAND_PATH", BASH);
        run.putExtra("com.termux.RUN_COMMAND_ARGUMENTS", new String[]{"-c", full});
        run.putExtra("com.termux.RUN_COMMAND_WORKDIR", HOME);
        run.putExtra("com.termux.RUN_COMMAND_BACKGROUND", true);
        run.putExtra("com.termux.RUN_COMMAND_SESSION_ACTION", "0");
        run.putExtra("com.termux.RUN_COMMAND_PENDING_INTENT", pi);
        waitingFor = tag;
        if (busyText != null) {
            if ("share".equals(tag)) setMsg(busyText, C_MUTED);
            else statusText.setText(busyText);
        }
        try {
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(run); else startService(run);
        } catch (Exception e) {
            waitingFor = null;
            showTermuxSettingHelp(e.getMessage());
            setBusy(false);
        }
    }

    long lastRefresh = 0;
    void refreshStatus() {
        long now = System.currentTimeMillis();
        if (now - lastRefresh < 1500) return; // never loop
        lastRefresh = now;
        runNep("status", "node nep.js status; echo URL=$(node nep.js url)", "Checking…");
    }

    void onTermuxResult(String tag, Bundle r) {
        String out = r.getString("stdout", "");
        String err = r.getString("stderr", "");
        String errmsg = r.getString("errmsg", "");
        int exit = r.getInt("exitCode", 0);
        int internalErr = r.getInt("err", -1);
        if (tag == null) tag = "";
        if (tag.equals(waitingFor)) waitingFor = null;

        if (internalErr > 0 && (out == null || out.isEmpty())) {
            // Termux refused to run it (usually allow-external-apps is off)
            showTermuxSettingHelp(errmsg);
            setBusy(false);
            statusText.setText("Not connected to Termux");
            return;
        }
        if (out.contains("NEP_NOT_INSTALLED")) {
            setupCard.removeAllViews();
            showSetup("Install nepTransfer in Termux",
                    "Open Termux, paste the copied command and press Enter. It downloads nepTransfer to ~/nepTransfer.",
                    "Copy command & open Termux", v -> {
                        copy("pkg install -y nodejs git cloudflared termux-api && termux-setup-storage; git clone https://github.com/bdxoul/nepTransfer.git ~/nepTransfer && cd ~/nepTransfer && npm install --omit=dev");
                        Intent i = getPackageManager().getLaunchIntentForPackage(TERMUX);
                        if (i != null) startActivity(i);
                    });
            setBusy(false);
            statusText.setText("nepTransfer is not installed in Termux yet");
            return;
        }
        setupCard.setVisibility(View.GONE);

        switch (tag) {
            case "status":
            case "start":
            case "stop": {
                Matcher m = Pattern.compile("https://[a-z0-9-]+\\.trycloudflare\\.com").matcher(out);
                publicUrl = m.find() ? m.group() : "";
                boolean serverUp = out.contains("Server   running") || out.contains("Server running") || out.contains("already running");
                if ("stop".equals(tag)) { refreshStatus(); return; }
                if ("start".equals(tag)) {
                    if (createInboxAfterStart) { createInboxAfterStart = false; ui.postDelayed(this::createInbox, 500); }
                    refreshStatus();
                    return;
                }
                if (serverUp) {
                    statusText.setText(publicUrl.isEmpty()
                            ? "Running on this phone only (no public link yet)"
                            : "Running · " + publicUrl);
                    statusText.setTextColor(C_OK);
                } else {
                    statusText.setText("Stopped. It starts automatically when you share a file.");
                    statusText.setTextColor(C_MUTED);
                }
                break;
            }
            case "share": {
                setBusy(false);
                Matcher m = Pattern.compile("(https?://\\S+/s/[0-9a-f]{32})").matcher(out);
                if (m.find()) {
                    lastLink = m.group(1);
                    resultLink.setText(lastLink);
                    String info = "";
                    Matcher i2 = Pattern.compile("\\n\\s+((?:\\d+ file\\(s\\)|text,)[^\\n]*)").matcher(out);
                    if (i2.find()) info = i2.group(1);
                    if (lastLink.startsWith("http://localhost")) {
                        info += (info.isEmpty() ? "" : "\n") + "No public link: the tunnel did not start. This link only works on this phone. Tap Start and share again.";
                        resultInfo.setTextColor(C_ERR);
                    } else {
                        info += (info.isEmpty() ? "" : "\n") + "Works while the server runs. A brand-new address can take about a minute.";
                        resultInfo.setTextColor(C_MUTED);
                    }
                    resultInfo.setText(info);
                    resultCard.setVisibility(View.VISIBLE);
                    setMsg("Link ready.", C_OK);
                    copy(lastLink);
                    if (pending.isEmpty() && textIn != null) textIn.setText("");
                    pending.clear();
                    showPending();
                    setMsg("Link ready and copied.", C_OK);
                    refreshStatus();
                } else {
                    setMsg("Could not create the link (exit " + exit + ").\n" + (err.isEmpty() ? out : err).trim(), C_ERR);
                }
                break;
            }
        }
    }

    void setBusy(boolean busy) {
        createBtn.setEnabled(!busy && (!pending.isEmpty() || hasText()));
        createBtn.setAlpha(createBtn.isEnabled() ? 1f : 0.5f);
        pickBtn.setEnabled(!busy);
        progress.setVisibility(busy ? View.VISIBLE : View.GONE);
    }

    // ---------------------------------------------------------------- create link

    void createLink() {
        if (!checkSetup()) return;
        if (pending.isEmpty()) { if (hasText()) createTextLink(); return; }
        final List<Uri> uris = new ArrayList<>(pending);
        final String title = titleIn.getText().toString().trim();
        final String pass = passIn.getText().toString();
        final String exp = EXPIRE_VALUES[expireIn.getSelectedItemPosition()];
        final String max = MAX_VALUES[maxIn.getSelectedItemPosition()];
        setBusy(true);
        progress.setIndeterminate(false);
        progress.setProgress(0);
        setMsg("Copying files for sharing…", C_MUTED);

        new Thread(() -> {
            try {
                List<String> paths = copyToDownloads(uris);
                StringBuilder cmd = new StringBuilder("node nep.js start >/dev/null 2>&1; node nep.js share");
                for (String p : paths) cmd.append(' ').append(q(p));
                if (!title.isEmpty()) cmd.append(" --name ").append(q(title));
                if (!pass.isEmpty()) cmd.append(" --password ").append(q(pass));
                if (!exp.isEmpty()) cmd.append(" --expire ").append(exp);
                if (!max.isEmpty()) cmd.append(" --max ").append(max);
                if (!stripIn.isChecked()) cmd.append(" --keep-meta");
                ui.post(() -> {
                    progress.setIndeterminate(true);
                    runNep("share", cmd.toString(), "Starting server and creating the link… (first start can take ~30 s)");
                });
            } catch (Exception e) {
                ui.post(() -> {
                    setBusy(false);
                    setMsg("Copy failed: " + e.getMessage(), C_ERR);
                });
            }
        }).start();
    }

    void createTextLink() {
        String t = textIn.getText().toString();
        if (t.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 500 * 1024) { setMsg("Text is too long (max 500 KB). Share it as a file.", C_ERR); return; }
        StringBuilder cmd = new StringBuilder("node nep.js start >/dev/null 2>&1; printf '%s' ").append(q(t)).append(" | node nep.js share --text -");
        String title = titleIn.getText().toString().trim();
        String pass = passIn.getText().toString();
        String exp = EXPIRE_VALUES[expireIn.getSelectedItemPosition()];
        String max = MAX_VALUES[maxIn.getSelectedItemPosition()];
        if (!title.isEmpty()) cmd.append(" --name ").append(q(title));
        if (!pass.isEmpty()) cmd.append(" --password ").append(q(pass));
        if (!exp.isEmpty()) cmd.append(" --expire ").append(exp);
        if (!max.isEmpty()) cmd.append(" --max ").append(max);
        setBusy(true);
        progress.setIndeterminate(true);
        runNep("share", cmd.toString(), "Creating the text link…");
    }

    // ---------------------------------------------------------------- inbox (talks to the local server directly)

    /** HTTP to the server on this phone. Loopback requests count as the owner. */
    static org.json.JSONObject local(String method, String path, String body) throws Exception {
        java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(LOCAL + path).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(2500);
        c.setReadTimeout(60000);
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream o = c.getOutputStream()) { o.write(body.getBytes("UTF-8")); }
        }
        int code = c.getResponseCode();
        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
        StringBuilder sb = new StringBuilder();
        if (in != null) {
            try (java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(in, "UTF-8"))) {
                String line; while ((line = r.readLine()) != null) sb.append(line);
            }
        }
        org.json.JSONObject j = sb.length() > 0 ? new org.json.JSONObject(sb.toString()) : new org.json.JSONObject();
        if (code >= 400) throw new Exception(j.optString("error", "HTTP " + code));
        return j;
    }

    void createInbox() {
        if (!checkSetup()) return;
        inboxStatus.setText("Creating receive link…");
        new Thread(() -> {
            try {
                org.json.JSONObject body = new org.json.JSONObject();
                body.put("name", "Send me files");
                body.put("expiresIn", 86400);
                body.put("maxSize", 1073741824L);
                String token = local("POST", "/api/inboxes", body.toString()).getString("token");
                String base = local("GET", "/api/info", null).optString("publicUrl", "");
                String link = (base.isEmpty() ? LOCAL : base) + "/u/" + token;
                ui.post(() -> {
                    lastLink = link;
                    resultLink.setText(link);
                    resultInfo.setText(base.isEmpty()
                            ? "No public link yet, so this only works on this phone. Tap Start, then create the receive link again."
                            : "Anyone with this link can send you files for 1 day (up to 1 GB each). Nothing is kept until you accept it below.");
                    resultInfo.setTextColor(base.isEmpty() ? C_ERR : C_MUTED);
                    resultCard.setVisibility(View.VISIBLE);
                    copy(link);
                    loadInbox();
                });
            } catch (java.io.IOException e) {
                ui.post(() -> {
                    createInboxAfterStart = true;
                    inboxStatus.setText("Starting the server first…");
                    runNep("start", "node nep.js start", "Starting server and public link…");
                });
            } catch (Exception e) {
                ui.post(() -> inboxStatus.setText("Could not create the link: " + e.getMessage()));
            }
        }).start();
    }

    void loadInbox() {
        if (inboxList == null) return;
        new Thread(() -> {
            try {
                org.json.JSONObject d = local("GET", "/api/inboxes", null);
                ui.post(() -> renderInbox(d));
            } catch (Exception e) {
                ui.post(() -> {
                    inboxList.removeAllViews();
                    inboxStatus.setText("Let others send files to this phone. You accept or reject each file.");
                });
            }
        }).start();
    }

    void renderInbox(org.json.JSONObject d) {
        inboxList.removeAllViews();
        org.json.JSONArray boxes = d.optJSONArray("boxes");
        int open = 0, waiting = 0;
        for (int i = 0; boxes != null && i < boxes.length(); i++) {
            org.json.JSONObject b = boxes.optJSONObject(i);
            if (!b.optBoolean("expired")) open++;
            org.json.JSONArray items = b.optJSONArray("items");
            for (int k = 0; items != null && k < items.length(); k++) {
                org.json.JSONObject it = items.optJSONObject(k);
                if (!"pending".equals(it.optString("status"))) continue;
                waiting++;
                inboxList.addView(inboxRow(b.optString("token"), it), fill(10));
            }
        }
        String dir = d.optString("receivedDir", "").replaceFirst("^.*/storage/downloads", "Download");
        inboxStatus.setText(waiting > 0
                ? waiting + (waiting == 1 ? " file is" : " files are") + " waiting. Accepted files go to " + dir + "."
                : open > 0 ? open + (open == 1 ? " receive link is" : " receive links are") + " open. Nothing waiting yet."
                : "Let others send files to this phone. You accept or reject each file.");
        inboxStatus.setTextColor(waiting > 0 ? C_TEXT : C_MUTED);
    }

    View inboxRow(String token, org.json.JSONObject it) {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.VERTICAL);
        r.setBackground(box(C_BG, C_LINE));
        r.setPadding(dp(12), dp(10), dp(12), dp(10));
        TextView name = text(it.optString("name"), 15, C_TEXT);
        r.addView(name);
        String from = it.optString("from", "");
        r.addView(text(human(it.optLong("size")) + (from.isEmpty() ? "" : " · from " + from) + " · " + it.optString("who"), 12, C_MUTED));
        LinearLayout b = row();
        String id = it.optString("id");
        String path = "/api/inbox/" + token + "/" + id;
        Button view = button(it.isNull("preview") ? "Download" : "View", false);
        Button ok = button("Accept", true);
        Button no = button("Reject", false);
        no.setTextColor(C_ERR);
        b.addView(view, wrap(0, 0));
        b.addView(ok, wrap(8, 0));
        b.addView(no, wrap(8, 0));
        r.addView(b, fill(8));
        view.setOnClickListener(v -> openUrl("http://localhost:3000" + path + "/file" + (it.isNull("preview") ? "" : "?inline=1")));
        ok.setOnClickListener(v -> decide(path + "/accept", ok, no, true));
        no.setOnClickListener(v -> new android.app.AlertDialog.Builder(this)
                .setMessage("Delete “" + it.optString("name") + "”?")
                .setPositiveButton("Delete", (dlg, w) -> decide(path + "/reject", ok, no, false))
                .setNegativeButton("Cancel", null).show());
        return r;
    }

    void decide(String path, Button ok, Button no, boolean accept) {
        ok.setEnabled(false);
        no.setEnabled(false);
        new Thread(() -> {
            try {
                org.json.JSONObject j = local("POST", path, null);
                String saved = j.optString("savedAs", "").replaceFirst("^.*/storage/downloads", "Download");
                ui.post(() -> { toast(accept ? "Saved to " + saved : "Deleted"); loadInbox(); });
            } catch (Exception e) {
                ui.post(() -> { ok.setEnabled(true); no.setEnabled(true); toast("Failed: " + e.getMessage()); });
            }
        }).start();
    }

    /** Copies the shared files into Download/nepTransfer/<time>/ so Termux can read them. */
    List<String> copyToDownloads(List<Uri> uris) throws Exception {
        ContentResolver cr = getContentResolver();
        String stamp = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(new Date());
        String rel = Environment.DIRECTORY_DOWNLOADS + "/nepTransfer/" + stamp;
        String base = Environment.getExternalStorageDirectory().getAbsolutePath() + "/" + rel + "/";
        long total = 0;
        List<String[]> infos = new ArrayList<>();
        for (Uri u : uris) { String[] i = nameAndSize(u); infos.add(i); total += Math.max(0, Long.parseLong(i[1])); }
        long done = 0;
        List<String> out = new ArrayList<>();
        byte[] buf = new byte[256 * 1024];
        for (int k = 0; k < uris.size(); k++) {
            String name = infos.get(k)[0];
            ContentValues v = new ContentValues();
            v.put(MediaStore.Downloads.DISPLAY_NAME, name);
            v.put(MediaStore.Downloads.RELATIVE_PATH, rel);
            v.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri dest = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (dest == null) throw new Exception("cannot create " + name);
            try (InputStream in = cr.openInputStream(uris.get(k)); OutputStream os = cr.openOutputStream(dest)) {
                if (in == null || os == null) throw new Exception("cannot read " + name);
                int n;
                while ((n = in.read(buf)) > 0) {
                    os.write(buf, 0, n);
                    done += n;
                    final int pct = total > 0 ? (int) (done * 100 / total) : 0;
                    final long d = done, t = total;
                    ui.post(() -> {
                        progress.setProgress(pct);
                        setMsg("Copying " + human(d) + (t > 0 ? " of " + human(t) : ""), C_MUTED);
                    });
                }
            }
            ContentValues fin = new ContentValues();
            fin.put(MediaStore.Downloads.IS_PENDING, 0);
            cr.update(dest, fin, null, null);
            String real = name;
            try (Cursor c = cr.query(dest, new String[]{MediaStore.Downloads.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) real = c.getString(0);
            }
            out.add(base + real);
        }
        return out;
    }
}
