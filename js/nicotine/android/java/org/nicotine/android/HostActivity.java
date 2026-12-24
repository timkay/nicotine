package org.nicotine.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.view.WindowManager;
import android.system.Os;
import android.util.Log;
import java.io.File;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import org.nicotine.runtime.Bridge;

/** Android lifecycle and asset bootstrap; application behavior lives in JS. */
public final class HostActivity extends Activity {
    static { System.loadLibrary("nicotine"); }
    // Activity callbacks run on Android's main thread. A replacement can be
    // created before the previous activity receives onDestroy.
    private static HostActivity engineOwner;
    private long lifecycle;
    private boolean started;
    private String homeBundle;
    private String bundledLauncher;
    private String currentBundle;

    public void setLifecycle(long callback) { lifecycle = callback; }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (getIntent().getBooleanExtra("keepScreenOn", false))
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        try {
            if (engineOwner != null && engineOwner != this) {
                HostActivity previous = engineOwner;
                previous.releaseEngine();
                previous.finish();
            }
            engineOwner = this;
            String home = getFilesDir().getAbsolutePath();
            Os.setenv("HOME", home, true);
            Os.setenv("XDG_CONFIG_HOME", home, true);
            Os.setenv("XDG_DATA_HOME", home, true);
            File bundle = new File(getCacheDir(), "app.nic");
            try (InputStream source = getAssets().open("app.nic")) {
                Files.copy(source, bundle.toPath(), StandardCopyOption.REPLACE_EXISTING);
            }
            bundledLauncher = bundle.getAbsolutePath();
            homeBundle = getPreferences(MODE_PRIVATE).getString("launcher", bundledLauncher);
            if (!homeBundle.equals(bundledLauncher)) {
                try { homeBundle = downloadedBundle(homeBundle).getPath(); }
                catch (Exception error) { homeBundle = bundledLauncher; }
            }
            String restored = state == null ? null : state.getString("bundle");
            String notified = getIntent().getStringExtra("notificationBundle");
            if (notified != null) notified = downloadedBundle(notified).getPath();
            startBundle(notified != null ? notified : restored == null ? homeBundle : restored);
        } catch (Throwable error) { showFailure(error); }
    }

    public String getCurrentBundle() { return currentBundle; }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String bundle = intent.getStringExtra("notificationBundle");
        if (bundle != null) {
            try {
                String selected = downloadedBundle(bundle).getPath();
                if (!selected.equals(currentBundle)) switchBundle(selected);
                else event("resume");
            } catch (Exception error) { showFailure(error); }
        }
    }

    private void startBundle(String path) {
        if (engineOwner != this || isFinishing() || isDestroyed()) return;
        currentBundle = path;
        try {
            Bridge.start(path, this);
            started = true;
        } catch (Throwable error) {
            if (!path.equals(bundledLauncher)) {
                Log.e("Nicotine", "Bundle startup failed: " + path, error);
                if (path.equals(homeBundle)) {
                    homeBundle = bundledLauncher;
                    getPreferences(MODE_PRIVATE).edit().remove("launcher").apply();
                }
                currentBundle = homeBundle;
                lifecycle = 0;
                startBundle(homeBundle);
            }
            showFailure(error);
        }
    }

    /** Called by the discovery app after it has successfully opened its UI. */
    public void useAsLauncher() {
        if (currentBundle.equals(bundledLauncher)) return;
        try {
            homeBundle = downloadedBundle(currentBundle).getPath();
            getPreferences(MODE_PRIVATE).edit().putString("launcher", homeBundle).apply();
        } catch (Exception error) { throw new IllegalArgumentException(error); }
    }

    private File downloadedBundle(String path) throws Exception {
        File allowed = new File(getFilesDir(), "bundles").getCanonicalFile();
        File selected = new File(path).getCanonicalFile();
        if (!selected.getPath().startsWith(allowed.getPath() + File.separator) || !selected.isFile())
            throw new IllegalArgumentException("Bundle must be in this app's bundle folder");
        return selected;
    }

    /** Post the handoff so the caller's QuickJS stack has completely unwound. */
    public void openBundle(String path) {
        new Handler(getMainLooper()).post(() -> {
            if (engineOwner != this || isFinishing() || isDestroyed()) return;
            try {
                File selected = downloadedBundle(path);
                switchBundle(selected.getPath());
            } catch (Throwable error) { showFailure(error); }
        });
    }

    private void switchBundle(String path) {
        if (engineOwner != this) return;
        releaseEngine();
        startBundle(path);
        event("resume");
    }

    @Override public void onSaveInstanceState(Bundle state) {
        state.putString("bundle", currentBundle);
        super.onSaveInstanceState(state);
    }

    @Override public void onBackPressed() {
        if (event("back")) return;
        if (currentBundle != null && !currentBundle.equals(homeBundle)) switchBundle(homeBundle);
        else super.onBackPressed();
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        event("activityResult", new Object[]{request, result, data});
    }

    private boolean event(String name) {
        return event(name, null);
    }

    private boolean event(String name, Object[] arguments) {
        if (engineOwner != this || !started || lifecycle == 0) return false;
        try {
            Object handled = Bridge.dispatch(lifecycle, name, arguments);
            Bridge.pump();
            return Boolean.TRUE.equals(handled);
        } catch (Throwable error) { showFailure(error); }
        return false;
    }

    @Override public void onResume() { super.onResume(); event("resume"); }
    @Override public void onPause() { event("pause"); super.onPause(); }
    @Override public void onDestroy() {
        if (engineOwner == this) {
            releaseEngine();
            engineOwner = null;
        }
        super.onDestroy();
    }

    private void releaseEngine() {
        event("destroy");
        if (started) { Bridge.stop(); started = false; }
        lifecycle = 0;
    }

    public void showFailure(Throwable error) {
        Log.e("Nicotine", "Android host failure", error);
        if (!isFinishing()) new AlertDialog.Builder(this).setTitle("Nicotine")
            .setMessage(error.toString()).setPositiveButton("Close", (dialog, button) -> {
                if (!started) finish();
            }).show();
    }
}
