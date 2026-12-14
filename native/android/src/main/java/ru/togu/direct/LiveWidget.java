package ru.togu.direct;

import android.app.*;
import android.appwidget.*;
import android.content.*;
import android.widget.RemoteViews;
import org.json.*;
import java.util.ArrayList;

public final class LiveWidget extends AppWidgetProvider {
    private static final String TICK = "ru.togu.direct.LIVE_TICK";

    @Override public void onReceive(Context ctx, Intent intent) {
        super.onReceive(ctx, intent);
        String action = intent.getAction();
        if (TICK.equals(action) || Intent.ACTION_TIME_CHANGED.equals(action) ||
            Intent.ACTION_TIMEZONE_CHANGED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action))
            refresh(ctx);
    }

    @Override public void onUpdate(Context ctx, AppWidgetManager manager, int[] ids) { refresh(ctx); }

    private static PendingIntent tick(Context ctx) {
        return PendingIntent.getBroadcast(ctx, 0, new Intent(ctx, LiveWidget.class).setAction(TICK),
            PendingIntent.FLAG_IMMUTABLE);
    }

    @Override public void onDisabled(Context ctx) {
        ctx.getSystemService(AlarmManager.class).cancel(tick(ctx));
    }

    private static LiveState read(SharedPreferences prefs, long now) throws JSONException {
        JSONObject data = new JSONObject(prefs.getString("live", "{}"));
        String id = data.optString("id"), code = data.optString("code");
        if (!id.equals(prefs.getString("active","")) || !code.equals(prefs.getString("code","")))
            return new LiveState();
        String key = id + ":" + code;
        long at = data.optLong("at");
        if (at == 0) return new LiveState();
        if (prefs.getLong(key+":changedAt",0) > at) {
            LiveState changed = new LiveState();
            changed.subject = "Расписание изменилось";
            changed.range = code + "  ·  Откройте для обновления";
            return changed;
        }
        JSONArray rows = data.getJSONArray("slots");
        ArrayList<LiveState.Slot> slots = new ArrayList<>();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            slots.add(new LiveState.Slot(row.getLong("start"),row.getLong("end"),
                row.getString("subject"),row.getString("room")));
        }
        LiveState state = LiveState.select(slots, now, at, code);
        long checked = Math.max(at, prefs.getLong(key+":at",0));
        if ((data.optBoolean("stale") && checked == at) || prefs.getLong(key+":failedAt",0) > checked ||
            now - checked > 6 * 60 * LiveState.MINUTE)
            state.next = "Сохранено  ·  " + LiveState.format(checked,"dd.MM HH:mm") + "  ·  " + code;
        return state;
    }

    static synchronized void refresh(Context ctx) {
        AppWidgetManager manager = AppWidgetManager.getInstance(ctx);
        int[] ids = manager.getAppWidgetIds(new ComponentName(ctx, LiveWidget.class));
        if (ids.length == 0) return;
        LiveState state;
        try { state = read(Portal.prefs(ctx), System.currentTimeMillis()); }
        catch (JSONException e) { state = new LiveState(); }
        RemoteViews view = new RemoteViews(ctx.getPackageName(), R.layout.togu_live);
        view.setTextViewText(R.id.live_status, state.status);
        view.setTextViewText(R.id.live_remaining, state.remaining);
        view.setTextViewText(R.id.live_subject, state.subject);
        view.setTextViewText(R.id.live_room, state.room);
        view.setTextViewText(R.id.live_range, state.range);
        view.setTextViewText(R.id.live_next, state.next);
        view.setProgressBar(R.id.live_bar, 1000, state.progress, false);
        Intent open = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
        if (open != null) view.setOnClickPendingIntent(R.id.live_card,
            PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_IMMUTABLE));
        manager.updateAppWidget(ids, view);
        AlarmManager alarms = ctx.getSystemService(AlarmManager.class);
        // Inexact, non-wakeup. Android may defer updates while the device sleeps.
        if (state.refresh > 0) alarms.set(AlarmManager.RTC, state.refresh, tick(ctx));
        else alarms.cancel(tick(ctx));
    }
}
