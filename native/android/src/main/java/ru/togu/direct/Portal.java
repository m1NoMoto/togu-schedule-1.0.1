package ru.togu.direct;

import android.content.Context;
import android.content.SharedPreferences;
import android.app.*;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import com.getcapacitor.JSObject;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import java.io.*;
import java.util.*;
import java.net.*;
import javax.net.ssl.HttpsURLConnection;

/** One serial reader for foreground requests and the periodic worker. */
final class Portal {
    static final String BASE = "https://togudv.ru/rasp/groups/";
    private static final long MINUTE = 60000L;
    private static long next;
    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("portal-v1", Context.MODE_PRIVATE);
    }

    static synchronized JSObject read(Context ctx, String id, String code, boolean force) throws Exception {
        boolean catalog = id.isEmpty();
        if (!catalog && (!id.matches("[0-9]{1,8}") || code.isEmpty())) throw new IOException("Invalid group");
        SharedPreferences p = prefs(ctx);
        long now = System.currentTimeMillis();
        String key = catalog ? "catalog" : id + ":" + code;
        long checked = p.getLong(key + ":at", 0);
        Calendar clock = Calendar.getInstance(TimeZone.getTimeZone("Asia/Vladivostok"));
        int hour = clock.get(Calendar.HOUR_OF_DAY);
        long ttl = catalog ? 12*60*MINUTE : (hour < 6 || hour >= 23 ? 240 : 30)*MINUTE;
        JSObject result = new JSObject();
        if (checked <= now && now-checked < (force ? 10000 : ttl) && p.contains(key)) {
            result.put("html", p.getString(key, ""));
            result.put("at", checked);
            return result;
        }
        if (now < p.getLong("blocked", 0)) throw new IOException("Portal cooldown");
        long wait = next - android.os.SystemClock.elapsedRealtime();
        if (wait > 0) Thread.sleep(wait);
        next = android.os.SystemClock.elapsedRealtime() + 3000;
        HttpsURLConnection c = (HttpsURLConnection)new URL(BASE + (catalog ? "" : id + "/")).openConnection();
        c.setInstanceFollowRedirects(false);
        c.setUseCaches(false);
        c.setConnectTimeout(10000);
        c.setReadTimeout(15000);
        c.setRequestProperty("Accept", "text/html");
        c.setRequestProperty("User-Agent", "TOGU-Schedule-Student-App/1.1");
        String html;
        try {
            int status = c.getResponseCode();
            if (status == 429 || status == 503) {
                long until = c.getHeaderFieldDate("Retry-After", 0);
                int seconds = c.getHeaderFieldInt("Retry-After", 0);
                long delay = Math.max(seconds * 1000L, status == 429 ? 15*MINUTE : MINUTE);
                p.edit().putLong("blocked", Math.max(until, System.currentTimeMillis()+delay)).apply();
            }
            if (status != 200) throw new IOException("HTTP " + status);
            if (c.getContentType() == null || !c.getContentType().toLowerCase(Locale.ROOT).startsWith("text/html"))
                throw new IOException("Expected HTML");
            try (InputStream in = c.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1) {
                    if (out.size()+n > 4*1024*1024) throw new IOException("Response too large");
                    out.write(buf,0,n);
                }
                html = out.toString("UTF-8");
            }
        } finally { c.disconnect(); }
        if (!html.toLowerCase(Locale.ROOT).contains("</html>")) throw new IOException("Incomplete HTML");
        Document page = Jsoup.parse(html);
        long at = System.currentTimeMillis();
        SharedPreferences.Editor edit = p.edit();
        boolean changed = false;
        if (catalog) {
            if (page.select(".inst_name").isEmpty() || page.select(".rasp-group-list a[href]").isEmpty())
                throw new IOException("Unknown catalog");
        } else {
            String fingerprint = SchedulePage.signature(page,id,code);
            String semester = page.select("p.semester").text();
            String previous = p.getString(key+":rows", null);
            if (!fingerprint.equals(previous)) edit.putLong(key+":changedAt",at);
            changed = previous != null && !previous.equals(fingerprint) && semester.equals(p.getString(key+":term",""));
            edit.putString(key+":rows",fingerprint).putString(key+":term",semester);
        }
        if (!edit.putString(key,html).putLong(key+":at",at).commit()) throw new IOException("Storage error");
        if (changed && id.equals(p.getString("active","")) && p.getBoolean("alerts",false)) notifyChange(ctx,code);
        result.put("html", html);
        result.put("at", at);
        return result;
    }

    private static void notifyChange(Context ctx, String code) {
        if (Build.VERSION.SDK_INT >= 33 && ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) return;
        NotificationManager manager = ctx.getSystemService(NotificationManager.class);
        String channel = "togu_updates";
        if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(
            new NotificationChannel(channel,"Обновления расписания",NotificationManager.IMPORTANCE_DEFAULT));
        PendingIntent open = PendingIntent.getActivity(ctx,0,ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName()),PendingIntent.FLAG_IMMUTABLE);
        manager.notify(701,new NotificationCompat.Builder(ctx,channel).setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Расписание ТОГУ · "+code).setContentText("На странице расписания есть изменения. Проверьте занятия.")
            .setAutoCancel(true).setContentIntent(open).build());
    }
}
