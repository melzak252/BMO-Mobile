package com.melzak.jakebot;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public class JakeBotService extends Service {

    public static volatile boolean isAppInForeground = false;

    private static final String CHANNEL_BG = "jakebot_background";
    private static final String CHANNEL_ALERTS = "jakebot_alerts";
    private static final int FOREGROUND_NOTIF_ID = 1;
    private static final int ALERT_NOTIF_BASE_ID = 100;
    private static final String ACTIVE_RUNS_URL = MainActivity.BASE_URL + "/api/runs/active";

    private ScheduledExecutorService executor;
    private final Map<String, String> knownRunStatuses = new HashMap<>();
    private final Set<String> notifiedRunIds = new HashSet<>();
    private int alertCounter = 0;

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannels();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification notification = buildForegroundNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(FOREGROUND_NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(FOREGROUND_NOTIF_ID, notification);
        }

        startPolling();
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
        super.onDestroy();
    }

    private void createNotificationChannels() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;

        NotificationChannel bgChannel = new NotificationChannel(
                CHANNEL_BG,
                "BMO Background",
                NotificationManager.IMPORTANCE_LOW
        );
        bgChannel.setDescription("Keeps BMO connected in the background");
        bgChannel.setShowBadge(false);
        nm.createNotificationChannel(bgChannel);

        NotificationChannel alertChannel = new NotificationChannel(
                CHANNEL_ALERTS,
                "BMO Notifications",
                NotificationManager.IMPORTANCE_HIGH
        );
        alertChannel.setDescription("Notifications when BMO tasks finish");
        alertChannel.enableVibration(true);
        nm.createNotificationChannel(alertChannel);
    }

    private Notification buildForegroundNotification() {
        PendingIntent contentIntent = createMainPendingIntent();
        return new Notification.Builder(this, CHANNEL_BG)
                .setContentTitle("BMO")
                .setContentText("BMO is running in background")
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(0xFF6ED3B8)
                .setContentIntent(contentIntent)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .build();
    }

    private PendingIntent createMainPendingIntent() {
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(
                this,
                0,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private synchronized void startPolling() {
        if (executor != null && !executor.isShutdown()) {
            return;
        }
        executor = Executors.newSingleThreadScheduledExecutor();
        executor.scheduleWithFixedDelay(this::pollActiveRuns, 3, 5, TimeUnit.SECONDS);
    }

    private void pollActiveRuns() {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(ACTIVE_RUNS_URL);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(4000);
            conn.setReadTimeout(4000);

            int code = conn.getResponseCode();
            if (code != 200) {
                return;
            }

            StringBuilder sb = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    sb.append(line);
                }
            }

            String body = sb.toString().trim();
            JSONArray runs;
            if (body.startsWith("[")) {
                runs = new JSONArray(body);
            } else if (body.startsWith("{")) {
                JSONObject obj = new JSONObject(body);
                runs = obj.optJSONArray("runs");
                if (runs == null) {
                    return;
                }
            } else {
                return;
            }

            Set<String> currentIds = new HashSet<>();
            for (int i = 0; i < runs.length(); i++) {
                JSONObject run = runs.optJSONObject(i);
                if (run == null) continue;
                String runId = run.optString("runId", "");
                String status = run.optString("status", "");
                if (runId.isEmpty() || status.isEmpty()) continue;

                currentIds.add(runId);
                String prevStatus = knownRunStatuses.get(runId);
                knownRunStatuses.put(runId, status);

                if ("running".equals(prevStatus) && ("done".equals(status) || "error".equals(status))) {
                    notifyRunFinished(runId, "error".equals(status));
                }
            }

            // If a previously running run vanished from /api/runs/active without a terminal status,
            // clean it up so the map stays bounded.
            knownRunStatuses.keySet().removeIf(id -> !currentIds.contains(id));
        } catch (Exception ignored) {
            // Network/server may be temporarily unreachable; retry on next poll.
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private void notifyRunFinished(String runId, boolean isError) {
        if (!notifiedRunIds.add(runId)) {
            return;
        }
        if (isAppInForeground && !isDeviceLocked()) {
            return;
        }

        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;

        String title = isError ? "BMO finished a task with an error" : "BMO finished a task";
        Notification notification = new Notification.Builder(this, CHANNEL_ALERTS)
                .setContentTitle(title)
                .setContentText("Tap to view")
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(0xFF6ED3B8)
                .setContentIntent(createMainPendingIntent())
                .setAutoCancel(true)
                .build();

        nm.notify(ALERT_NOTIF_BASE_ID + (alertCounter++ % 50), notification);
    }

    private boolean isDeviceLocked() {
        KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
        return km != null && km.isKeyguardLocked();
    }
}
