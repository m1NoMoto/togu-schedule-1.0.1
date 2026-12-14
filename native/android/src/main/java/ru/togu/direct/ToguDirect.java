package ru.togu.direct;

import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import androidx.work.*;
import java.util.concurrent.*;

@CapacitorPlugin(name="ToguDirect")
public class ToguDirect extends Plugin {
    private static final ExecutorService queue = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void read(PluginCall call) {
        queue.execute(() -> {
            try {
                call.resolve(Portal.read(getContext(), call.getString("id",""), call.getString("code",""), call.getBoolean("force",false)));
            } catch (Exception e) { call.reject(e.getMessage(), e); }
        });
    }

    @PluginMethod
    public void live(PluginCall call) {
        Portal.prefs(getContext()).edit().putString("live", call.getData().toString()).apply();
        LiveWidget.refresh(getContext());
        call.resolve();
    }

    @PluginMethod
    public void watch(PluginCall call) {
        String id = call.getString("id","");
        Portal.prefs(getContext()).edit().putString("active",id).putString("code",call.getString("code",""))
            .putBoolean("alerts",call.getBoolean("alerts",false)).apply();
        Constraints network = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        PeriodicWorkRequest job = new PeriodicWorkRequest.Builder(ScheduleWorker.class, 1, TimeUnit.HOURS)
            .setConstraints(network).setInitialDelay(1,TimeUnit.HOURS).build();
        WorkManager.getInstance(getContext()).enqueueUniquePeriodicWork("togu-group",ExistingPeriodicWorkPolicy.KEEP,job);
        call.resolve();
    }
}
