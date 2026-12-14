package ru.togu.direct;

import java.text.SimpleDateFormat;
import java.util.*;

final class LiveState {
    static final long MINUTE = 60000L, DAY = 1440 * MINUTE;
    static final class Slot {
        final long start, end;
        final String subject, room;
        Slot(long start, long end, String subject, String room) {
            this.start = start;
            this.end = end;
            this.subject = subject;
            this.room = room;
        }
    }

    String status = "ТОГУ · Live", remaining = "", subject = "Откройте расписание";
    String range = "", room = "", next = "Нажмите, чтобы открыть";
    int progress;
    long refresh;

    static String format(long time, String pattern) {
        SimpleDateFormat fmt = new SimpleDateFormat(pattern, new Locale("ru"));
        fmt.setTimeZone(TimeZone.getTimeZone("Asia/Vladivostok"));
        return fmt.format(new Date(time));
    }

    private static String duration(long ms) {
        long minutes = (ms + MINUTE - 1) / MINUTE;
        return minutes < 60 ? minutes + " мин" : minutes / 60 + " ч " + minutes % 60 + " мин";
    }

    static LiveState select(List<Slot> slots, long now, long checked, String group) {
        LiveState s = new LiveState();
        s.range = group;
        if (checked <= 0 || now - checked >= 28 * DAY) return s;
        long midnight = now - (now + 10 * 60 * MINUTE) % DAY;
        long tomorrow = midnight + DAY;
        Slot first = null, second = null, previous = null;
        for (Slot slot : slots) {
            if (slot.end <= now) {
                if (slot.start >= midnight) previous = slot;
            } else if (first == null) first = slot;
            else { second = slot; break; }
        }
        if (first == null) {
            s.subject = previous == null ? "Нет ближайших пар" : "На сегодня всё";
            s.status = "●  " + group;
            s.range = "Проверьте расписание в приложении";
            return s;
        }
        s.subject = first.subject;
        s.room = first.room;
        s.range = format(first.start, "HH:mm") + "  —  " + format(first.end, "HH:mm");
        s.refresh = tomorrow;
        if (first.start >= tomorrow) {
            s.status = first.start < tomorrow + DAY ? "●  Завтра" : "●  " + format(first.start, "EEE, d MMM");
            s.remaining = previous == null ? "Сегодня без пар" : "На сегодня всё";
        } else {
            boolean current = first.start <= now;
            long until = current ? first.end : first.start;
            s.status = current ? "●  Сейчас" : previous == null ? "●  Первая пара" : "●  Перерыв";
            s.remaining = (current ? "Ещё " : "Через ") + duration(until - now);
            long from = current ? first.start : previous == null ? now : previous.end;
            if (from < now) s.progress = (int)(1000 * (now - from) / (until - from));
            s.refresh = Math.min(until, now - now % MINUTE + (until - now > 120 * MINUTE ? 15 : 1) * MINUTE);
        }
        if (second != null && format(first.start,"yyyyMMdd").equals(format(second.start,"yyyyMMdd"))) {
            String label = second.start == first.start ? "Также" : "Далее";
            s.next = label + "    " + format(second.start,"HH:mm") + "    " + second.subject + "    " + second.room;
        } else s.next = "Последняя пара дня  ·  " + group;
        return s;
    }
}
