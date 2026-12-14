package ru.togu.direct;

import java.util.List;

class LiveStateTest {
    public static void main(String[] args) {
        long m = LiveState.MINUTE;
        long day = 20000 * LiveState.DAY - 600*m;
        long start = day + 510*m;
        var slots = List.of(new LiveState.Slot(start,start+90*m,"A","101"),
            new LiveState.Slot(start+100*m,start+190*m,"B","102"),
            new LiveState.Slot(start+3*LiveState.DAY,start+3*LiveState.DAY+90*m,"C","103"));
        assert LiveState.select(slots,start-1,day,"G").remaining.equals("Через 1 мин");
        var current = LiveState.select(slots,start+45*m,day,"G");
        assert current.progress == 500 && current.remaining.equals("Ещё 45 мин");
        assert current.range.equals("08:30  —  10:00") && current.next.contains("B");
        var pause = LiveState.select(slots,start+90*m,day,"G");
        assert pause.status.contains("Перерыв") && pause.subject.equals("B");
        assert LiveState.select(slots,start+100*m,day,"G").status.contains("Сейчас");
        assert LiveState.select(slots,start+190*m,day,"G").remaining.equals("На сегодня всё");
        assert LiveState.select(slots,day+2*LiveState.DAY,day,"G").status.contains("Завтра");
        assert LiveState.select(List.of(),day,day,"G").subject.equals("Нет ближайших пар");
        assert LiveState.select(slots,start,0,"G").refresh == 0;
    }
}
