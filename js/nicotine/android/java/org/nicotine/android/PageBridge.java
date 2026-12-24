package org.nicotine.android;

import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import org.nicotine.runtime.Bridge;

/** WebView invokes JS interfaces on its worker thread; queue onto the owner. */
public final class PageBridge {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final HostActivity activity;
    private long callback;

    public PageBridge(HostActivity activity, long callback) {
        this.activity = activity;
        this.callback = callback;
    }

    @JavascriptInterface public void postMessage(String message) {
        if (message == null || message.length() > 262144) return;
        main.post(() -> {
            if (callback == 0) return;
            try {
                Bridge.dispatch(callback, "message", new Object[]{message});
                Bridge.pump();
            } catch (Throwable error) { activity.showFailure(error); }
        });
    }

    public void close() { callback = 0; main.removeCallbacksAndMessages(null); }
}
