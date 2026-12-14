import assert from 'node:assert/strict';
import { createPortal, catalog, fixture } from './support.mjs';
const group = {id:'68805',code:'СУЗ(с) - 51'};
const html = fixture();
let calls = 0;
const portal = createPortal(async ({id}) => {
  calls++;
  return {html:id ? html : catalog,at:1700000000000};
});
const list = await portal.catalog();
assert.equal(list.groups.length,6);
assert.equal(list.groups[0].course,2);
assert.equal(list.groups[0].id,group.id);
const [a,b] = await Promise.all([portal.schedule(group),portal.schedule(group)]);
assert.equal(calls,2);
assert.equal(a.lessons.length,25);
assert.deepEqual(a,b);
assert.equal(a.lessons[1].startTime,'08:30');
assert.deepEqual(a.lessons.slice(0,5).map(l=>l.weekParity),['odd','even','odd','even','both']);
assert.deepEqual(a.lessons.slice(0,5).map(l=>l.subgroup),['1','1','2','2','all']);
assert.equal(a.fetchedAtIso,new Date(1700000000000).toISOString());
for (const bad of [html.slice(0,-10), html.replace('68805','123'),html.replace('51','52'),
    html.replace(/<table[\s\S]+<\/table>/,'<table class="rasp"></table>'), '<html>Ошибка</html>']) {
  await assert.rejects(createPortal(async()=>({html:bad,at:Date.now()})).schedule(group));
}
await assert.rejects(portal.schedule({...group,id:'not-a-group'}));
console.log('Проверены каталог, обе недели, подгруппы, объединение запросов и отклонение неверных ответов');
