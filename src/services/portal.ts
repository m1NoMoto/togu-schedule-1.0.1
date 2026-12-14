import { Capacitor, registerPlugin } from '@capacitor/core';
import { parseOfficialGroupsHtml, parseOfficialScheduleHtml } from './toguParser.ts';

type Page = { html: string; at: number };
type Group = { id: string; code: string };
export const android = Capacitor.getPlatform() === 'android';
const direct = registerPlugin<{
  read(params: Group & { force: boolean }): Promise<Page>;
  live(params: Group & { at: number; stale: boolean; slots: {
    start: number; end: number; subject: string; room: string;
  }[] }): Promise<void>;
  watch(params: Group & { alerts: boolean }): Promise<void>;
}>('ToguDirect');

export const updateLive = (data: Parameters<typeof direct.live>[0]) => direct.live(data);

export function watchGroup({ id, code }: Group, alerts: boolean) {
  return android ? direct.watch({ id, code, alerts }) : Promise.resolve();
}

async function download(group: Group, force: boolean): Promise<Page> {
  if (android) return direct.read({ id: group.id, code: group.code, force });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18000);
  try {
    const response = await fetch('/api/togu/groups' + (group.id ? '/' + group.id : ''), {
      signal: controller.signal, cache: 'no-store'
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();
    if (data.staleCache) throw new Error('Шлюз вернул устаревшие данные');
    return { html: data.html, at: Date.parse(data.fetchedAtIso) };
  } finally { clearTimeout(timer); }
}

export function createPortal(read = download) {
  const requests = new Map<string, Promise<Page>>();
  function page(group: Group, force: boolean) {
    if (group.id && !/^\d{1,8}$/.test(group.id)) throw new Error('Некорректный ID');
    const pending = requests.get(group.id);
    if (pending) return pending;
    const task = read(group, force).then(result => {
      if (!Number.isFinite(result.at) || result.at <= 0 || !result.html?.trim().endsWith('</html>'))
        throw new Error('Неполный ответ ТОГУ');
      return result;
    }).finally(() => requests.delete(group.id));
    requests.set(group.id, task);
    return task;
  }
  return {
    async catalog() {
      const {html, at} = await page({id:'', code:''}, false);
      const groups = parseOfficialGroupsHtml(html);
      if (groups.some(g => !/^\d{1,8}$/.test(g.id)) || new Set(groups.map(g => g.id)).size !== groups.length)
        throw new Error('Некорректный каталог');
      return {groups, at};
    },
    async schedule(group: Group, force = false) {
      const {html, at} = await page(group, force);
      const doc = parseOfficialScheduleHtml(html, group.id, 'official_live');
      const normalize = (s: string) => s.replace(/\s/g, '').toLowerCase();
      const weekly = html.split(/id=["']cal_week["']/i)[0];
      const rows = weekly.match(/<td\b[^>]*class=["'][^"']*\btime-discipline\b/gi)?.length;
      if (!group.id || doc.groupId !== group.id || normalize(doc.groupCode) !== normalize(group.code) ||
          !/href=["']\/exams\/\d+\/?["']/i.test(html) || !doc.semester ||
          !/id=["']all_weeks["']/i.test(html) || !/id=["']cal_week["']/i.test(html) ||
          !doc.lessons.length || rows !== doc.lessons.length ||
          doc.lessons.some(l => !l.pairNumber || !l.startTime || !l.dayOfWeek))
        throw new Error('Не удалось подтвердить группу или полноту расписания');
      doc.fetchedAtIso = new Date(at).toISOString();
      return doc;
    }
  };
}
export const portal = createPortal();
