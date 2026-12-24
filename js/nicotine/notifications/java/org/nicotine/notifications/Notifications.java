package org.nicotine.notifications;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.InputStream;
import org.json.JSONObject;
import org.nicotine.android.HostActivity;

/** Native Android notifications shared by downloaded apps. No JS on FCM threads. */
public final class Notifications {
    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("nicotine-notifications", Context.MODE_PRIVATE);
    }
    public static synchronized void register(Activity activity, String appId, String title) {
        if (!appId.matches("[a-zA-Z0-9_.-]{1,128}")) throw new IllegalArgumentException("Invalid app identity");
        preferences(activity).edit().putString(appId + ".title", title)
            .putString(appId + ".bundle", ((HostActivity)activity).getCurrentBundle()).apply();
        NotificationManager manager = activity.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(appId, title, NotificationManager.IMPORTANCE_DEFAULT));
        if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED)
            activity.requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 4102);
        try {
            if (FirebaseApp.getApps(activity).isEmpty()) {
                JSONObject config;
                try (InputStream input = activity.getAssets().open("firebase-config.json")) {
                    java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
                    byte[] block = new byte[4096]; int count;
                    while ((count = input.read(block)) != -1) bytes.write(block, 0, count);
                    config = new JSONObject(new String(bytes.toByteArray(), java.nio.charset.StandardCharsets.UTF_8));
                }
                FirebaseOptions options = new FirebaseOptions.Builder().setApplicationId(config.getString("application_id"))
                    .setApiKey(config.getString("api_key")).setProjectId(config.getString("project_id"))
                    .setGcmSenderId(config.getString("sender_id")).build();
                FirebaseApp.initializeApp(activity, options);
            }
            FirebaseMessaging.getInstance().setAutoInitEnabled(true);
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                if (task.isSuccessful()) saveToken(activity, task.getResult());
                else Log.w("Nicotine", "FCM registration failed", task.getException());
            });
        } catch (Exception error) { Log.w("Nicotine", "Push is unavailable in this host", error); }
    }
    public static void saveToken(Context context, String token) {
        preferences(context).edit().putString("token", token).apply();
        Log.i("Nicotine", "FCM device registration available");
    }
    public static String token(Context context) { return preferences(context).getString("token", ""); }
    public static String takePeer(Activity activity) {
        String peer = activity.getIntent().getStringExtra("notificationPeer");
        activity.getIntent().removeExtra("notificationPeer");
        return peer == null ? "" : peer;
    }
    public static void show(Context context, String appId, String peer) {
        SharedPreferences saved = preferences(context);
        String bundle = saved.getString(appId + ".bundle", "");
        if (bundle.isEmpty()) return;
        Intent intent = new Intent(context, HostActivity.class).putExtra("notificationBundle", bundle)
            .putExtra("notificationPeer", peer).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int id = (appId + ":" + peer).hashCode();
        PendingIntent tap = PendingIntent.getActivity(context, id, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(context, appId)
            .setSmallIcon(android.R.drawable.sym_action_chat).setContentTitle(saved.getString(appId + ".title", appId))
            .setContentText("New message from " + peer).setContentIntent(tap).setAutoCancel(true).build();
        try { context.getSystemService(NotificationManager.class).notify(id, notification); }
        catch (SecurityException denied) { Log.w("Nicotine", "Notification permission is disabled"); }
    }
}
