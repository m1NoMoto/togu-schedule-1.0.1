import { createServer } from 'vite';
const server = await createServer({ server: { middlewareMode: true, ws: false, hmr: false, watch: null }, appType: 'custom' });
const app = await server.ssrLoadModule('/src/App.tsx');
const { createPortal } = await server.ssrLoadModule('/src/services/portal.ts');
await server.close();
export { app, createPortal };

export const catalog = `<html><p class="inst_name">Институт (<b>ИАСиД</b>)</p>
<table class="rasp-group-list"><tr><th>2 курс</th><th>5 курс</th></tr>
<tr><td><a href="/rasp/groups/68805/">СУЗ(с) - 51</a></td><td>
${[1,2,3,4,5].map(i => '<a href="/rasp/groups/'+i+'/">Тест '+i+'</a>').join('')}
</td></tr></table></html>`;

// Synthetic rows, including a shared time cell and both week types.
export function fixture() {
  const days = ['Понедельник','Вторник','Среда','Четверг','Пятница'];
  return `<html><h1>Расписание занятий группы СУЗ(с) - 51</h1>
<p class="semester">Осень 2026</p><a href="/exams/68805/">Сессия</a>
<div id="all_weeks">${days.map(day => `<h3 class="rasp-weekday-title">${day}</h3>
<table class="rasp">${[1,2,3,4,5].map((n) => `<tr>
${n%2 || n===5 ? '<td class="time-hour" rowspan="'+(n===5?1:2)+'">'+Math.ceil(n/2)+' пара ('+['08:30','10:10','11:50'][Math.floor((n-1)/2)]+')</td>' : ''}
<td class="time-weektype">${n===5?'':n%2?'Ч':'З'}</td>
<td class="time-discipline"><span class="event-type">пр</span>
${n<5?'<span class="event-subgroup">'+Math.ceil(n/2)+' подгруппа</span>':''}
Предмет ${n}<br><strong>01.09.2026 – 11.01.2027</strong></td>
<td class="time-room"><a href="/rasp/rooms/1/">101</a></td>
<td class="time-prepod"><a href="/rasp/teacher/1/">Преподаватель</a></td></tr>`).join('')}</table>`).join('')}</div>
<div id="cal_week"></div></html>`;
}
