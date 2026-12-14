package ru.togu.direct;

import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

final class SchedulePage {
    static String signature(Document page, String id, String code) throws IOException {
        String semester = page.select("p.semester").text();
        String heading = page.select("h1").text().replaceFirst("(?iu)^Расписание занятий группы\\s*", "");
        if (semester.isEmpty() || !heading.replace(" ","").equalsIgnoreCase(code.replace(" ",""))
            || page.select("a[href=/exams/"+id+"/], a[href=/exams/"+id+"]").isEmpty()
            || page.select("#all_weeks table.rasp td.time-discipline").isEmpty()
            || page.getElementById("cal_week") == null)
            throw new IOException("Unverified schedule");
        List<String> rows = new ArrayList<>();
        for (Element row : page.select("#all_weeks tr, #cal_week tr")) {
            if (row.select("td.time-discipline").isEmpty()) continue;
            Element table = row.closest("table");
            Element day = table == null ? null : table.previousElementSibling();
            if (day == null || !day.tagName().equals("h3")) throw new IOException("Unknown date");
            rows.add(day.text()+"|"+row.text());
        }
        if (rows.isEmpty()) throw new IOException("No rows");
        return semester + "\n" + rows;
    }
}
