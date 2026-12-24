package org.nicotine.notifications;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

public final class PushService extends FirebaseMessagingService {
    @Override public void onNewToken(String token) { Notifications.saveToken(this, token); }
    @Override public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        String app = data.get("app_id"), peer = data.get("peer");
        if (app == null || !app.matches("[a-zA-Z0-9_.-]{1,128}") || peer == null || peer.length() > 96) return;
        Notifications.show(this, app, peer);
    }
}
