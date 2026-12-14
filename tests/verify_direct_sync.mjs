import assert from 'node:assert/strict';
import { app, createPortal, fixture } from './support.mjs';
const store = new Map();
Object.defineProperty(globalThis,'localStorage',{value:{
  getItem: key => store.get(key) ?? null,
  setItem: (key,value) => store.set(key,value)
}});
const group = {id:'68805', code:'СУЗ(с) - 51'};
const at = Date.now() - 600000;
let db = app.createEmptySharedDatabase();
async function sync(html, time = at) {
  const portal = createPortal(async () => {
    if (!html) throw new Error('HTTP 503');
    return {html, at:time};
  });
  const result = await new app.ToguScheduleSyncEngine().syncSchedule({
    groupId: group.id, groupCode: group.code, currentDb:db, forceManual:true,
    fetchDocumentFn: () => portal.schedule(group)
  });
  db = result.nextDb;
  return result;
}
const html = fixture();
const initial = await sync(html);
assert.equal(initial.updatedDb,true);
assert.equal(initial.changes.length,0);
assert.equal((await sync(html)).outcome,'no_changes');
for (const bad of [null, html.replace('68805','68806'), html.replace(/<table[\s\S]+<\/table>/,'<table class="rasp"></table>')]) {
  const failed = await sync(bad);
  assert.equal(failed.outcome,'source_unavailable_fallback');
  assert.equal(failed.statusState.isStale,true);
  assert.equal(failed.statusState.lastSuccessfulSyncIso,new Date(at).toISOString());
  const restored = app.loadSharedScheduleDatabase();
  assert.equal(app.selectGroupScheduleFromDb(restored,group.id).lessons.length,25);
  assert.equal(app.selectGroupScheduleFromDb(restored,'68806').lessons.length,0);
}
const recovered = await sync(html.replace('08:30','08:35'),at+60000);
assert.equal(recovered.statusState.isStale,false);
assert.equal(recovered.updatedDb,true);
assert.ok(recovered.changes.some(c=>c.changeType==="rescheduled_time"));
assert.ok(app.selectGroupScheduleFromDb(db,group.id).lessons.some(l=>l.startTime==='08:35'));
assert.equal((await sync(html.replace('Осень 2026','Весна 2027'))).changes.length,0);
console.log('Проверены первая загрузка, кэш, сбой, изоляция групп, восстановление и смена семестра');

// Projection used by the Android home screen, independent of the selected UI date.
const meta = {sourceKind:'official_live', serverWeekLabel:'Ч', serverWeekParity:'odd',
  lastSyncedAtIso:'2026-12-13T16:00:00Z'};
const monday = {dayOfWeek:1, weekParity:'odd', subgroup:'1', startTime:'08:30', endTime:'10:00',
  subject:'A', room:'101', dateFrom:'2026-12-14', dateTo:'2026-12-21'};
const slots = app.liveSlots('2026-12-14', [
  monday, {...monday, subgroup:'2'}, {...monday, overrideStatus:'cancelled'},
  {...monday, subgroup:'all', weekParity:'even', subject:'B'},
  {...monday, overrideStatus:'rescheduled', overrideNewDate:'2026-12-16', overrideNewRoomCode:'202'}
], '1', meta);
assert.deepEqual(slots.map(s=>[s.subject,s.room,new Date(s.start).toISOString()]),[
  ['A','101','2026-12-13T22:30:00.000Z'],
  ['A','202','2026-12-15T22:30:00.000Z'],
  ['B','101','2026-12-20T22:30:00.000Z']
]);
