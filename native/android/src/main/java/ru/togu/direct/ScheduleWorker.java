package ru.togu.direct;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.work.*;

public class ScheduleWorker extends Worker {
    public ScheduleWorker(Context context, WorkerParameters params) { super(context, params); }
    @Override public Result doWork() {
        SharedPreferences prefs = Portal.prefs(getApplicationContext());
        String id = prefs.getString("active","");
        if (id.isEmpty()) return Result.success();
        try {
            Portal.read(getApplicationContext(),id,prefs.getString("code",""),false);
            return Result.success();
        } catch (Exception e) {
            // Keep the last copy. The next periodic run will try again.
            return Result.failure();
        }
    }
}
