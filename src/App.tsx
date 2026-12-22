import { App as NativeApp } from '@capacitor/app';
import { version } from '../package.json';
import { lessonDestination, campusRoom } from './campus/room';
import { useDaySwipe } from './useDaySwipe';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Calendar, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Star, Settings,
  SlidersHorizontal, GraduationCap, Layers, MapPin, X, Search, Check, User, Bell,
  RefreshCw, ArrowUpRight, FileText, Moon, List, Upload, BookOpen, Clock, Users,
  Map as MapIcon, CalendarCheck, AlertCircle } from 'lucide-react';

import { android, portal, watchGroup, updateLive } from './services/portal';
import { LocalNotifications } from '@capacitor/local-notifications';
import {
  inferGroupMetadata, parseOfficialGroupsHtml, parseOfficialScheduleHtml,
  type OfficialLessonType, type OfficialWeekParity, type ParsedCalendarEvent, type ParsedLessonSlot,
  type ParsedScheduleDocument, type ScheduleDiffItem
} from './services/toguParser';
export * from './services/toguParser';

// ============================================================================
// ЧАСТЬ 2: РЕЛЯЦИОННОЕ ХРАНИЛИЩЕ РАСПИСАНИЯ (SharedScheduleDB) И
// ИЗОЛИРОВАННОЕ ХРАНИЛИЩЕ ПОЛЬЗОВАТЕЛЬСКИХ НАСТРОЕК (UserPreferencesStore)
// ============================================================================

// Встроенный реляционный движок хранения расписания и изолированных настроек

export type LessonOverrideStatus = 'normal' | 'cancelled' | 'rescheduled';

export interface DbSubjectRecord {
  id: string;
  title: string;
}

export interface DbTeacherRecord {
  id: string;
  fullName: string;
  academicTitle: string;
  profileUrl: string;
}

export interface DbClassroomRecord {
  id: string;
  roomCode: string;
  buildingName: string;
  roomUrl: string;
  isOnline: boolean;
}

export interface DbScheduleSlotRecord {
  slotKey: string; // Уникальный натуральный ключ (защита от дубликатов при повторной синхронизации)
  groupId: string;
  semesterCode: string;
  dayOfWeek: number;
  pairNumber: number;
  startTime: string;
  endTime: string;
  weekParity: 'both' | OfficialWeekParity;
  subgroup: 'all' | '1' | '2';
  subjectId: string;
  lessonType: OfficialLessonType;
  eventTypeShort: string;
  eventTypeFull: string;
  teacherId: string;
  classroomId: string;
  dateRange: string;
  dateFrom: string;
  dateTo: string;
  isOnline: boolean;
  syncedAtIso: string;
}

export interface DbScheduleOverrideRecord {
  slotKey: string;
  groupId: string;
  status: LessonOverrideStatus;
  reason: string;
  newDate?: string;
  newPairNumber?: number;
  newStartTime?: string;
  newRoomCode?: string;
  updatedAtIso: string;
}

export interface DbGroupSyncMeta {
  groupId: string;
  groupCode: string;
  semester: string;
  serverDateText: string;
  serverWeekParity: OfficialWeekParity;
  serverWeekLabel: string;
  examsUrl: string;
  sourceKind: ParsedScheduleDocument['sourceKind'];
  sourceUrl: string;
  contentHash: string;
  lastSyncedAtIso: string;
  syncCount: number;
}

export interface DbSyncLogRecord {
  id: string;
  groupId: string;
  groupCode: string;
  syncedAtIso: string;
  sourceKind: string;
  insertedCount: number;
  updatedCount: number;
  unchangedCount: number;
  removedCount: number;
  duplicatesPrevented: number;
  totalGroupSlots: number;
  contentHash: string;
}

export interface SharedScheduleDatabaseState {
  schemaVersion: number;
  subjects: Record<string, DbSubjectRecord>;
  teachers: Record<string, DbTeacherRecord>;
  classrooms: Record<string, DbClassroomRecord>;
  scheduleSlots: Record<string, DbScheduleSlotRecord>;
  scheduleOverrides: Record<string, DbScheduleOverrideRecord>;
  calendarEvents: Record<string, ParsedCalendarEvent & { groupId: string }>;
  groupMeta: Record<string, DbGroupSyncMeta>;
  syncLogs: DbSyncLogRecord[];
}

export interface UserPreferencesRecord {
  deviceAnonId: string;
  primaryGroupId: string;
  favoriteGroupIds: string[];
  subgroup: 'all' | '1' | '2';
  theme: 'dark' | 'oled' | 'light';
  accent: 'blue' | 'emerald' | 'violet' | 'amber';
  compactCards: boolean;
  showWindows: boolean;
  showBigBreak: boolean;
  showPairNumbers: boolean;
  autoWeekParity: boolean;
  personalNotes: Record<string, string>;
  updatedAtIso: string;
}

export const SHARED_DB_STORAGE_KEY = 'togu_shared_schedule_db_verified_v1';
export const USER_PREFS_STORAGE_KEY = 'togu_user_preferences_v3';

export function makeSubjectSlug(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-zа-яё0-9]+/gi, '_')
    .replace(/^_+|_+$/g, '');
  return `subj_${cleaned || 'item'}`;
}

export function extractEntityIdFromUrl(url: string, fallbackPrefix: string, fallbackName: string): string {
  const match = url ? url.match(/(\d+)/) : null;
  if (match) return `${fallbackPrefix}_${match[1]}`;
  const slug = fallbackName
    .toLowerCase()
    .replace(/[^a-zа-яё0-9]+/gi, '_')
    .replace(/^_+|_+$/g, '');
  return `${fallbackPrefix}_${slug || 'default'}`;
}

export function parseRuDateRangeToIso(dateRange: string): { dateFrom: string; dateTo: string } {
  const matches = [...(dateRange || '').matchAll(/(\d{2})\.(\d{2})\.(\d{4})/g)];
  if (matches.length >= 2) {
    const d1 = `${matches[0][3]}-${matches[0][2]}-${matches[0][1]}`;
    const d2 = `${matches[1][3]}-${matches[1][2]}-${matches[1][1]}`;
    return { dateFrom: d1, dateTo: d2 };
  }
  return { dateFrom: '', dateTo: '' };
}

// Формирование уникального натурального композитного ключа слота расписания
export function buildNaturalSlotKey(
  groupId: string,
  dayOfWeek: number,
  pairNumber: number,
  weekParity: 'both' | OfficialWeekParity,
  subgroup: 'all' | '1' | '2',
  subjectId: string
): string {
  return `${groupId}__d${dayOfWeek}__p${pairNumber}__w${weekParity}__sg${subgroup}__${subjectId}`;
}

export function createEmptySharedDatabase(): SharedScheduleDatabaseState {
  return {
    schemaVersion: 3,
    subjects: {},
    teachers: {},
    classrooms: {},
    scheduleSlots: {},
    scheduleOverrides: {},
    calendarEvents: {},
    groupMeta: {},
    syncLogs: [],
  };
}

export function loadSharedScheduleDatabase(): SharedScheduleDatabaseState {
  try {
    const raw = localStorage.getItem(SHARED_DB_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SharedScheduleDatabaseState;
      if (parsed && parsed.schemaVersion === 3 && parsed.scheduleSlots) {
        return parsed;
      }
    }
  } catch {
    // ignore storage errors
  }
  return createEmptySharedDatabase();
}

export function saveSharedScheduleDatabase(db: SharedScheduleDatabaseState): void {
  try {
    localStorage.setItem(SHARED_DB_STORAGE_KEY, JSON.stringify(db));
  } catch {
    throw new Error('Не удалось сохранить расписание на устройстве');
  }
}

// Идемпотентная централизованная синхронизация расписания группы (UPSERT без дубликатов)
export function syncGroupScheduleToDatabase(
  db: SharedScheduleDatabaseState,
  doc: ParsedScheduleDocument
): {
  nextDb: SharedScheduleDatabaseState;
  syncLog: DbSyncLogRecord;
} {
  const nowIso = new Date().toISOString();
  const nextSubjects = { ...db.subjects };
  const nextTeachers = { ...db.teachers };
  const nextClassrooms = { ...db.classrooms };
  const nextSlots = { ...db.scheduleSlots };
  const nextCalEvents = { ...db.calendarEvents };

  let insertedCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  let duplicatesPrevented = 0;

  const incomingSlotKeys = new Set<string>();

  for (const lesson of doc.lessons) {
    // 1. Нормализуем предмет (subjects)
    const subjectId = makeSubjectSlug(lesson.subject);
    nextSubjects[subjectId] = {
      id: subjectId,
      title: lesson.subject,
    };

    // 2. Нормализуем преподавателя (teachers)
    const teacherId = extractEntityIdFromUrl(lesson.teacherUrl, 't', lesson.teacher);
    nextTeachers[teacherId] = {
      id: teacherId,
      fullName: lesson.teacher,
      academicTitle: lesson.teacherTitle,
      profileUrl: lesson.teacherUrl,
    };

    // 3. Нормализуем аудиторию (classrooms)
    const classroomId = extractEntityIdFromUrl(
      lesson.roomUrl,
      'r',
      lesson.isOnline ? 'online_eios' : lesson.room
    );
    nextClassrooms[classroomId] = {
      id: classroomId,
      roomCode: lesson.room,
      buildingName: lesson.building,
      roomUrl: lesson.roomUrl,
      isOnline: lesson.isOnline,
    };

    // 4. Вычисляем уникальный натуральный ключ слота (защита от дубликатов)
    const slotKey = buildNaturalSlotKey(
      doc.groupId,
      lesson.dayOfWeek,
      lesson.pairNumber,
      lesson.weekParity,
      lesson.subgroup,
      subjectId
    );

    // Если в рамках одного пакета или при повторной синхронизации ключ уже есть — дубликат предотвращён
    if (incomingSlotKeys.has(slotKey)) {
      duplicatesPrevented++;
      continue;
    }
    incomingSlotKeys.add(slotKey);

    const { dateFrom, dateTo } = parseRuDateRangeToIso(lesson.dateRange);
    const existing = nextSlots[slotKey];

    const newRecord: DbScheduleSlotRecord = {
      slotKey,
      groupId: doc.groupId,
      semesterCode: doc.semester,
      dayOfWeek: lesson.dayOfWeek,
      pairNumber: lesson.pairNumber,
      startTime: lesson.startTime,
      endTime: lesson.endTime,
      weekParity: lesson.weekParity,
      subgroup: lesson.subgroup,
      subjectId,
      lessonType: lesson.type,
      eventTypeShort: lesson.eventTypeShort,
      eventTypeFull: lesson.eventTypeFull,
      teacherId,
      classroomId,
      dateRange: lesson.dateRange,
      dateFrom,
      dateTo,
      isOnline: lesson.isOnline,
      syncedAtIso: nowIso,
    };

    if (!existing) {
      nextSlots[slotKey] = newRecord;
      insertedCount++;
    } else {
      duplicatesPrevented++;
      const isModified =
        existing.startTime !== newRecord.startTime ||
        existing.endTime !== newRecord.endTime ||
        existing.semesterCode !== newRecord.semesterCode ||
        existing.teacherId !== newRecord.teacherId ||
        existing.classroomId !== newRecord.classroomId ||
        existing.lessonType !== newRecord.lessonType ||
        existing.dateRange !== newRecord.dateRange ||
        existing.isOnline !== newRecord.isOnline;

      if (isModified) {
        nextSlots[slotKey] = newRecord;
        updatedCount++;
      } else {
        nextSlots[slotKey] = { ...existing, syncedAtIso: nowIso };
        unchangedCount++;
      }
    }
  }

  // Удаляем устаревшие слоты этой группы, которых больше нет в расписании
  let removedCount = 0;
  for (const [key, slot] of Object.entries(nextSlots)) {
    if (slot.groupId === doc.groupId && !incomingSlotKeys.has(key)) {
      delete nextSlots[key];
      removedCount++;
    }
  }

  // Синхронизируем календарные события сессии (#cal_week) с дедупликацией по натуральному ключу
  const incomingCalKeys = new Set<string>();
  for (const ev of doc.calendarEvents) {
    const subjSlug = makeSubjectSlug(ev.subject);
    nextSubjects[subjSlug] = { id: subjSlug, title: ev.subject };
    const calKey = `${doc.groupId}__cal__${ev.dateTitle}__${ev.timeRange}__${subjSlug}__${ev.eventTypeShort}`;
    incomingCalKeys.add(calKey);
    nextCalEvents[calKey] = {
      ...ev,
      id: calKey,
      groupId: doc.groupId,
    };
  }
  for (const [calKey, calEv] of Object.entries(nextCalEvents)) {
    if (calEv.groupId === doc.groupId && !incomingCalKeys.has(calKey)) {
      delete nextCalEvents[calKey];
    }
  }

  const prevMeta = db.groupMeta[doc.groupId];
  const nextGroupMeta: DbGroupSyncMeta = {
    groupId: doc.groupId,
    groupCode: doc.groupCode,
    semester: doc.semester,
    serverDateText: doc.serverDateText,
    serverWeekParity: doc.serverWeekParity,
    serverWeekLabel: doc.serverWeekLabel,
    examsUrl: doc.examsUrl,
    sourceKind: doc.sourceKind,
    sourceUrl: doc.sourceUrl,
    contentHash: doc.contentHash,
    lastSyncedAtIso: doc.fetchedAtIso,
    syncCount: (prevMeta?.syncCount || 0) + 1,
  };

  const syncLog: DbSyncLogRecord = {
    id: `sync_${doc.groupId}_${Date.now()}`,
    groupId: doc.groupId,
    groupCode: doc.groupCode,
    syncedAtIso: nowIso,
    sourceKind: doc.sourceKind,
    insertedCount,
    updatedCount,
    unchangedCount,
    removedCount,
    duplicatesPrevented,
    totalGroupSlots: incomingSlotKeys.size,
    contentHash: doc.contentHash,
  };

  // Добавляем дефолтный пример переноса для группы 68805, если оверрайдов ещё не было,
  // чтобы студент мог сразу видеть и тестировать работу отметок об отмене и переносе
  const nextOverrides = { ...db.scheduleOverrides };

  const nextDb: SharedScheduleDatabaseState = {
    schemaVersion: 3,
    subjects: nextSubjects,
    teachers: nextTeachers,
    classrooms: nextClassrooms,
    scheduleSlots: nextSlots,
    scheduleOverrides: nextOverrides,
    calendarEvents: nextCalEvents,
    groupMeta: {
      ...db.groupMeta,
      [doc.groupId]: nextGroupMeta,
    },
    syncLogs: [syncLog, ...db.syncLogs].slice(0, 30),
  };

  saveSharedScheduleDatabase(nextDb);
  return { nextDb, syncLog };
}

// Установка или сброс отметки об отмене / переносе конкретного занятия в БД
export function upsertScheduleOverrideInDb(
  db: SharedScheduleDatabaseState,
  override: DbScheduleOverrideRecord
): SharedScheduleDatabaseState {
  const nextOverrides = { ...db.scheduleOverrides };
  if (override.status === 'normal' && !override.reason.trim()) {
    delete nextOverrides[override.slotKey];
  } else {
    nextOverrides[override.slotKey] = {
      ...override,
      updatedAtIso: new Date().toISOString(),
    };
  }
  const nextDb: SharedScheduleDatabaseState = {
    ...db,
    scheduleOverrides: nextOverrides,
  };
  saveSharedScheduleDatabase(nextDb);
  return nextDb;
}

// Выборка (SELECT JOIN) расписания группы из реляционных таблиц БД
export interface HydratedScheduleSlot extends ParsedLessonSlot {
  slotKey: string;
  dateFrom: string;
  dateTo: string;
  overrideStatus: LessonOverrideStatus;
  overrideReason?: string;
  overrideNewDate?: string;
  overrideNewPairNumber?: number;
  overrideNewStartTime?: string;
  overrideNewRoomCode?: string;
}

export function selectGroupScheduleFromDb(
  db: SharedScheduleDatabaseState,
  groupId: string
): {
  meta: DbGroupSyncMeta | null;
  lessons: HydratedScheduleSlot[];
  calendarEvents: ParsedCalendarEvent[];
} {
  const meta = db.groupMeta[groupId] || null;
  const rawSlots = Object.values(db.scheduleSlots).filter((s) => s.groupId === groupId);

  const lessons: HydratedScheduleSlot[] = rawSlots.map((slot) => {
    const subj = db.subjects[slot.subjectId];
    const teacher = db.teachers[slot.teacherId];
    const room = db.classrooms[slot.classroomId];
    const ov = db.scheduleOverrides[slot.slotKey];

    return {
      id: slot.slotKey,
      slotKey: slot.slotKey,
      pairNumber: slot.pairNumber,
      startTime: slot.startTime,
      endTime: slot.endTime,
      subject: subj ? subj.title : slot.subjectId,
      type: slot.lessonType,
      eventTypeShort: slot.eventTypeShort,
      eventTypeFull: slot.eventTypeFull,
      room: room ? room.roomCode : '—',
      roomUrl: room ? room.roomUrl : '',
      building: room ? room.buildingName : 'Учебный корпус ТОГУ',
      teacher: teacher ? teacher.fullName : 'Преподаватель кафедры',
      teacherTitle: teacher ? teacher.academicTitle : '',
      teacherUrl: teacher ? teacher.profileUrl : '',
      subgroup: slot.subgroup,
      weekParity: slot.weekParity,
      dayOfWeek: slot.dayOfWeek,
      dateRange: slot.dateRange,
      dateFrom: slot.dateFrom,
      dateTo: slot.dateTo,
      isOnline: slot.isOnline,
      overrideStatus: ov ? ov.status : 'normal',
      overrideReason: ov?.reason,
      overrideNewDate: ov?.newDate,
      overrideNewPairNumber: ov?.newPairNumber,
      overrideNewStartTime: ov?.newStartTime,
      overrideNewRoomCode: ov?.newRoomCode,
    };
  });

  const calendarEvents = Object.values(db.calendarEvents).filter((c) => c.groupId === groupId);

  return { meta, lessons, calendarEvents };
}

// ============================================================================
// ИЗОЛИРОВАННОЕ ХРАНИЛИЩЕ ПОЛЬЗОВАТЕЛЬСКИХ НАСТРОЕК (UserPreferencesStore)
// Хранится отдельно от общих таблиц расписания и не требует регистрации
// ============================================================================

export function createDefaultUserPreferences(): UserPreferencesRecord {
  return {
    deviceAnonId: `anon_togu_${Math.random().toString(36).slice(2, 10)}`,
    primaryGroupId: '68805',
    favoriteGroupIds: [],
    subgroup: 'all',
    theme: 'dark',
    accent: 'blue',
    compactCards: false,
    showWindows: true,
    showBigBreak: true,
    showPairNumbers: true,
    autoWeekParity: true,
    personalNotes: {},
    updatedAtIso: new Date().toISOString(),
  };
}

export function loadUserPreferences(): UserPreferencesRecord {
  const defaults = createDefaultUserPreferences();
  try {
    const raw = localStorage.getItem(USER_PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserPreferencesRecord>;
      return {
        ...defaults,
        ...parsed,
        favoriteGroupIds: Array.isArray(parsed.favoriteGroupIds)
          ? Array.from(new Set(parsed.favoriteGroupIds))
          : defaults.favoriteGroupIds,
        personalNotes: parsed.personalNotes && typeof parsed.personalNotes === 'object' ? parsed.personalNotes : {},
      };
    }
  } catch {
    // ignore storage errors
  }
  return defaults;
}

export function saveUserPreferences(prefs: UserPreferencesRecord): void {
  try {
    localStorage.setItem(
      USER_PREFS_STORAGE_KEY,
      JSON.stringify({
        ...prefs,
        updatedAtIso: new Date().toISOString(),
      })
    );
  } catch {
    // ignore storage errors
  }
}


// ============================================================================
// ЧАСТЬ 3: ПЛАНИРОВЩИК ЛОКАЛЬНЫХ УВЕДОМЛЕНИЙ И КАРТОЧКИ ЭКРАНА БЛОКИРОВКИ ANDROID
// (Поддержка Capacitor @capacitor/local-notifications + Web Notifications +
//  Часовой пояс Хабаровска Asia/Vladivostok UTC+10 + Защита от дубликатов)
// ============================================================================

export type NotificationLeadMinutes = 5 | 10 | 15 | 30;

export interface ScheduledLessonNotification {
  notificationId: number;       // Детерминированный 31-битный ID для Android AlarmManager
  dedupKey: string;             // Уникальный ключ дедупликации (groupId + isoDate + slotKey)
  slotKey: string;
  groupId: string;
  groupCode: string;
  isoDate: string;              // YYYY-MM-DD (по календарю Хабаровска)
  pairNumber: number;
  startTime: string;            // HH:MM (с учётом переноса, если есть)
  endTime: string;
  leadMinutes: NotificationLeadMinutes;
  triggerEpochMs: number;       // Точный timestamp срабатывания (UTC мс, рассчитанный от UTC+10 Хабаровск)
  lessonStartEpochMs: number;   // Точный timestamp начала пары (UTC мс)
  triggerTimeKhabarovsk: string;// Форматированное время срабатывания по Хабаровску (например, "10:00 (ХБР, UTC+10)")
  title: string;                // Заголовок: "Через 10 мин: 2 пара (10:10–11:40) • ауд. 502ц"
  body: string;                 // Текст: Предмет • тип • преподаватель • корпус
  subject: string;
  room: string;
  building: string;
  teacher: string;
  isRescheduled: boolean;
  payloadHash: string;          // Хэш содержимого для отслеживания изменений расписания
}

export interface OngoingLockScreenNotification {
  notificationId: 1001;         // Фиксированный ID постоянного уведомления (setOngoing(true))
  channelId: 'togu_lockscreen_ongoing';
  visibility: 'PUBLIC';         // NotificationCompat.VISIBILITY_PUBLIC (видно на заблокированном экране)
  ongoing: true;
  state: 'ongoing_pair' | 'upcoming_pair' | 'no_more_pairs';
  groupCode: string;
  headline: string;             // Например: "Следующая: 3-я пара через 15 мин (11:50) • ауд. 326ц"
  subject: string;              // Название предмета
  timeRange: string;            // "3 пара • 11:50 – 13:20"
  roomAndBuilding: string;      // "ауд. 326ц • Главный корпус (Центр)"
  teacher: string;
  progressPercent?: number;
  updatedAtKhabarovsk: string;
}

export interface NotificationReconcileReport {
  reconciledAtIso: string;
  reconciledAtKhabarovsk: string;
  enabled: boolean;
  leadMinutes: NotificationLeadMinutes;
  scheduledCount: number;
  insertedCount: number;
  updatedCount: number;
  cancelledForCancelledLessons: number;
  duplicatesPrevented: number;
  activeNotifications: ScheduledLessonNotification[];
  cancelledLessonAlerts: Array<{ slotKey: string; subject: string; pairNumber: number; reason: string }>;
  ongoingLockScreenCard: OngoingLockScreenNotification | null;
}

export const KHABAROVSK_TIMEZONE = 'Asia/Vladivostok'; // UTC+10 круглый год

export function toKhabarovskEpochMs(isoDate: string, timeHHMM: string): number {
  const cleanTime = /^\d{2}:\d{2}$/.test(timeHHMM) ? timeHHMM : '08:30';
  const isoWithOffset = `${isoDate}T${cleanTime}:00+10:00`;
  const ms = Date.parse(isoWithOffset);
  return Number.isNaN(ms) ? Date.now() : ms;
}

export function formatKhabarovskDateTime(epochMs: number): string {
  try {
    const formatter = new Intl.DateTimeFormat('ru-RU', {
      timeZone: KHABAROVSK_TIMEZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return `${formatter.format(new Date(epochMs))} (ХБР, UTC+10)`;
  } catch {
    const khbMs = epochMs + 10 * 3600 * 1000;
    const d = new Date(khbMs);
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    return `${hh}:${mm} (UTC+10)`;
  }
}

export function formatKhabarovskTimeOnly(epochMs: number): string {
  try {
    const formatter = new Intl.DateTimeFormat('ru-RU', {
      timeZone: KHABAROVSK_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return formatter.format(new Date(epochMs));
  } catch {
    const khbMs = epochMs + 10 * 3600 * 1000;
    const d = new Date(khbMs);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  }
}

export function computeDeterministicNotificationId(dedupKey: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < dedupKey.length; i++) {
    hash ^= dedupKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const positive31Bit = (hash >>> 0) & 0x7fffffff;
  return positive31Bit < 2000 ? positive31Bit + 2000 : positive31Bit;
}

const PAIR_END_LOOKUP: Record<number, { start: string; end: string }> = {
  1: { start: '08:30', end: '10:00' },
  2: { start: '10:10', end: '11:40' },
  3: { start: '11:50', end: '13:20' },
  4: { start: '13:50', end: '15:20' },
  5: { start: '15:30', end: '17:00' },
  6: { start: '17:10', end: '18:40' },
  7: { start: '18:50', end: '20:20' },
  8: { start: '20:30', end: '22:00' },
};

export function reconcileScheduleNotifications(params: {
  groupId: string;
  groupCode: string;
  lessons: HydratedScheduleSlot[];
  selectedSubgroup: 'all' | '1' | '2';
  targetIsoDate: string;
  targetWeekParity: OfficialWeekParity;
  simulatedMinutesOfDay: number;
  notificationsEnabled: boolean;
  leadMinutes: NotificationLeadMinutes;
  lockScreenOngoingEnabled: boolean;
  previousNotifications: ScheduledLessonNotification[];
}): NotificationReconcileReport {
  const {
    groupId,
    groupCode,
    lessons,
    selectedSubgroup,
    targetIsoDate,
    targetWeekParity,
    simulatedMinutesOfDay,
    notificationsEnabled,
    leadMinutes,
    lockScreenOngoingEnabled,
    previousNotifications,
  } = params;

  const nowIso = new Date().toISOString();
  const simHours = Math.floor(simulatedMinutesOfDay / 60);
  const simMins = simulatedMinutesOfDay % 60;
  const simTimeStr = `${String(simHours).padStart(2, '0')}:${String(simMins).padStart(2, '0')}`;
  const referenceNowEpochMs = toKhabarovskEpochMs(targetIsoDate, simTimeStr);

  const [y, m, d] = targetIsoDate.split('-').map(Number);
  const dateObj = new Date(y, m - 1, d, 12, 0, 0);
  const jsDay = dateObj.getDay();
  const dayOfWeek = jsDay === 0 ? 7 : jsDay;

  const dayCandidateSlots = lessons.filter((slot) => {
    if (slot.dayOfWeek !== dayOfWeek) return false;
    if (slot.weekParity !== 'both' && slot.weekParity !== targetWeekParity) return false;
    if (selectedSubgroup !== 'all' && slot.subgroup !== 'all' && slot.subgroup !== selectedSubgroup) return false;
    if (slot.dateFrom && targetIsoDate < slot.dateFrom) return false;
    if (slot.dateTo && targetIsoDate > slot.dateTo) return false;
    return true;
  });

  const cancelledLessonAlerts: Array<{ slotKey: string; subject: string; pairNumber: number; reason: string }> = [];
  const activeDaySlots: HydratedScheduleSlot[] = [];

  for (const slot of dayCandidateSlots) {
    if (slot.overrideStatus === 'cancelled') {
      cancelledLessonAlerts.push({
        slotKey: slot.slotKey,
        subject: slot.subject,
        pairNumber: slot.pairNumber,
        reason: slot.overrideReason || 'Занятие отменено',
      });
    } else {
      activeDaySlots.push(slot);
    }
  }

  if (!notificationsEnabled) {
    return {
      reconciledAtIso: nowIso,
      reconciledAtKhabarovsk: formatKhabarovskDateTime(referenceNowEpochMs),
      enabled: false,
      leadMinutes,
      scheduledCount: 0,
      insertedCount: 0,
      updatedCount: 0,
      cancelledForCancelledLessons: cancelledLessonAlerts.length,
      duplicatesPrevented: 0,
      activeNotifications: [],
      cancelledLessonAlerts,
      ongoingLockScreenCard: null,
    };
  }

  const prevByDedupKey = new Map<string, ScheduledLessonNotification>();
  for (const prev of previousNotifications) {
    prevByDedupKey.set(prev.dedupKey, prev);
  }

  let insertedCount = 0;
  let updatedCount = 0;
  let duplicatesPrevented = 0;
  let cancelledForCancelledLessons = 0;

  for (const cancelled of cancelledLessonAlerts) {
    const cancelDedupKey = `${groupId}__${targetIsoDate}__${cancelled.slotKey}`;
    if (prevByDedupKey.has(cancelDedupKey)) {
      cancelledForCancelledLessons++;
    }
  }
  if (cancelledForCancelledLessons === 0 && cancelledLessonAlerts.length > 0) {
    cancelledForCancelledLessons = cancelledLessonAlerts.length;
  }

  const nextNotifications: ScheduledLessonNotification[] = [];
  const seenKeysInBatch = new Set<string>();

  const sortedActiveSlots = [...activeDaySlots].sort((a, b) => {
    const pairA = a.overrideStatus === 'rescheduled' && a.overrideNewPairNumber ? a.overrideNewPairNumber : a.pairNumber;
    const pairB = b.overrideStatus === 'rescheduled' && b.overrideNewPairNumber ? b.overrideNewPairNumber : b.pairNumber;
    return pairA - pairB;
  });

  for (const slot of sortedActiveSlots) {
    const isRescheduled = slot.overrideStatus === 'rescheduled';
    const effectivePair = isRescheduled && slot.overrideNewPairNumber ? slot.overrideNewPairNumber : slot.pairNumber;
    const effectiveStart =
      isRescheduled && slot.overrideNewStartTime
        ? slot.overrideNewStartTime
        : PAIR_END_LOOKUP[effectivePair]?.start || slot.startTime;
    const effectiveEnd = PAIR_END_LOOKUP[effectivePair]?.end || slot.endTime;
    const effectiveRoom =
      isRescheduled && slot.overrideNewRoomCode
        ? slot.overrideNewRoomCode
        : slot.isOnline
        ? 'ДИСТАН. (ЭИОС)'
        : slot.room;

    const dedupKey = `${groupId}__${targetIsoDate}__${slot.slotKey}`;
    if (seenKeysInBatch.has(dedupKey)) {
      duplicatesPrevented++;
      continue;
    }
    seenKeysInBatch.add(dedupKey);

    const notificationId = computeDeterministicNotificationId(dedupKey);
    const lessonStartEpochMs = toKhabarovskEpochMs(targetIsoDate, effectiveStart);
    const triggerEpochMs = lessonStartEpochMs - leadMinutes * 60 * 1000;
    const triggerTimeKhabarovsk = `${formatKhabarovskTimeOnly(triggerEpochMs)} (ХБР, UTC+10)`;

    const roomLabel = slot.isOnline ? effectiveRoom : `ауд. ${effectiveRoom}`;
    const reschedulePrefix = isRescheduled ? '[ПЕРЕНОС] ' : '';

    const title = `${reschedulePrefix}Через ${leadMinutes} мин: ${effectivePair} пара (${effectiveStart}–${effectiveEnd}) • ${roomLabel}`;
    const body = `${slot.subject} (${slot.eventTypeShort || 'зан.'}) • ${slot.teacher} • ${slot.building}`;
    const payloadHash = `${effectivePair}|${effectiveStart}|${effectiveRoom}|${leadMinutes}|${slot.subject}|${slot.teacher}`;

    const prevItem = prevByDedupKey.get(dedupKey);
    if (!prevItem) {
      insertedCount++;
    } else {
      duplicatesPrevented++;
      if (prevItem.payloadHash !== payloadHash) {
        updatedCount++;
      }
    }

    nextNotifications.push({
      notificationId,
      dedupKey,
      slotKey: slot.slotKey,
      groupId,
      groupCode,
      isoDate: targetIsoDate,
      pairNumber: effectivePair,
      startTime: effectiveStart,
      endTime: effectiveEnd,
      leadMinutes,
      triggerEpochMs,
      lessonStartEpochMs,
      triggerTimeKhabarovsk,
      title,
      body,
      subject: slot.subject,
      room: effectiveRoom,
      building: slot.building,
      teacher: slot.teacher,
      isRescheduled,
      payloadHash,
    });
  }

  let ongoingLockScreenCard: OngoingLockScreenNotification | null = null;
  if (lockScreenOngoingEnabled) {
    let foundOngoing: HydratedScheduleSlot | null = null;
    let foundUpcoming: HydratedScheduleSlot | null = null;
    let ongoingProgress = 0;
    let waitMins = 0;
    let leftMins = 0;

    for (const slot of sortedActiveSlots) {
      const isRescheduled = slot.overrideStatus === 'rescheduled';
      const effectivePair = isRescheduled && slot.overrideNewPairNumber ? slot.overrideNewPairNumber : slot.pairNumber;
      const effectiveStart =
        isRescheduled && slot.overrideNewStartTime
          ? slot.overrideNewStartTime
          : PAIR_END_LOOKUP[effectivePair]?.start || slot.startTime;
      const effectiveEnd = PAIR_END_LOOKUP[effectivePair]?.end || slot.endTime;

      const [sh, sm] = effectiveStart.split(':').map(Number);
      const [eh, em] = effectiveEnd.split(':').map(Number);
      const startM = sh * 60 + sm;
      const endM = eh * 60 + em;

      if (simulatedMinutesOfDay >= startM && simulatedMinutesOfDay <= endM) {
        foundOngoing = slot;
        leftMins = endM - simulatedMinutesOfDay;
        ongoingProgress = Math.min(100, Math.max(0, Math.round(((simulatedMinutesOfDay - startM) / (endM - startM)) * 100)));
        break;
      }
      if (simulatedMinutesOfDay < startM && !foundUpcoming) {
        foundUpcoming = slot;
        waitMins = startM - simulatedMinutesOfDay;
      }
    }

    if (foundOngoing) {
      const isRes = foundOngoing.overrideStatus === 'rescheduled';
      const effPair = isRes && foundOngoing.overrideNewPairNumber ? foundOngoing.overrideNewPairNumber : foundOngoing.pairNumber;
      const effStart = isRes && foundOngoing.overrideNewStartTime ? foundOngoing.overrideNewStartTime : foundOngoing.startTime;
      const effEnd = PAIR_END_LOOKUP[effPair]?.end || foundOngoing.endTime;
      const effRoom = isRes && foundOngoing.overrideNewRoomCode ? foundOngoing.overrideNewRoomCode : foundOngoing.room;

      ongoingLockScreenCard = {
        notificationId: 1001,
        channelId: 'togu_lockscreen_ongoing',
        visibility: 'PUBLIC',
        ongoing: true,
        state: 'ongoing_pair',
        groupCode,
        headline: `Идёт ${effPair}-я пара (осталось ${leftMins} мин) • ${foundOngoing.isOnline ? effRoom : 'ауд. ' + effRoom}`,
        subject: foundOngoing.subject,
        timeRange: `${effPair} пара • ${effStart} – ${effEnd}`,
        roomAndBuilding: `${foundOngoing.isOnline ? effRoom : 'ауд. ' + effRoom} • ${foundOngoing.building}`,
        teacher: `${foundOngoing.teacher} (${foundOngoing.teacherTitle || 'преп.'})`,
        progressPercent: ongoingProgress,
        updatedAtKhabarovsk: formatKhabarovskTimeOnly(referenceNowEpochMs),
      };
    } else if (foundUpcoming) {
      const isRes = foundUpcoming.overrideStatus === 'rescheduled';
      const effPair = isRes && foundUpcoming.overrideNewPairNumber ? foundUpcoming.overrideNewPairNumber : foundUpcoming.pairNumber;
      const effStart = isRes && foundUpcoming.overrideNewStartTime ? foundUpcoming.overrideNewStartTime : foundUpcoming.startTime;
      const effEnd = PAIR_END_LOOKUP[effPair]?.end || foundUpcoming.endTime;
      const effRoom = isRes && foundUpcoming.overrideNewRoomCode ? foundUpcoming.overrideNewRoomCode : foundUpcoming.room;

      ongoingLockScreenCard = {
        notificationId: 1001,
        channelId: 'togu_lockscreen_ongoing',
        visibility: 'PUBLIC',
        ongoing: true,
        state: 'upcoming_pair',
        groupCode,
        headline: `Следующая: ${effPair}-я пара через ${waitMins} мин (${effStart}) • ${foundUpcoming.isOnline ? effRoom : 'ауд. ' + effRoom}`,
        subject: foundUpcoming.subject,
        timeRange: `${effPair} пара • ${effStart} – ${effEnd}`,
        roomAndBuilding: `${foundUpcoming.isOnline ? effRoom : 'ауд. ' + effRoom} • ${foundUpcoming.building}`,
        teacher: `${foundUpcoming.teacher} (${foundUpcoming.teacherTitle || 'преп.'})`,
        updatedAtKhabarovsk: formatKhabarovskTimeOnly(referenceNowEpochMs),
      };
    } else {
      ongoingLockScreenCard = {
        notificationId: 1001,
        channelId: 'togu_lockscreen_ongoing',
        visibility: 'PUBLIC',
        ongoing: true,
        state: 'no_more_pairs',
        groupCode,
        headline: `На выбранный день (${targetIsoDate}) активных пар больше нет`,
        subject: 'Все учебные занятия завершены или выходной день',
        timeRange: 'Свободное время',
        roomAndBuilding: 'Кампус ТОГУ, ул. Тихоокеанская, 136',
        teacher: `Группа ${groupCode}`,
        updatedAtKhabarovsk: formatKhabarovskTimeOnly(referenceNowEpochMs),
      };
    }
  }

  return {
    reconciledAtIso: nowIso,
    reconciledAtKhabarovsk: formatKhabarovskDateTime(referenceNowEpochMs),
    enabled: true,
    leadMinutes,
    scheduledCount: nextNotifications.length,
    insertedCount,
    updatedCount,
    cancelledForCancelledLessons,
    duplicatesPrevented,
    activeNotifications: nextNotifications,
    cancelledLessonAlerts,
    ongoingLockScreenCard,
  };
}




// Компактный реестр всех 753 групп ТОГУ из официального HTML /rasp/groups/: [id, code, instShort, course]
const OFFICIAL_COMPACT_GROUPS: Array<[string, string, string, number]> = [["68975", "А(б) - 61", "ИАСиД", 1], ["68976", "А(б) - 62", "ИАСиД", 1], ["69002", "АГ(б)оз - 61", "ИАСиД", 1], ["69050", "А(м) - 61", "ИАСиД", 1], ["68967", "ДАС(б) - 61", "ИАСиД", 1], ["69003", "ДМД(б) - 61", "ИАСиД", 1], ["69004", "ДПИ(б) - 61", "ИАСиД", 1], ["69095", "ЗМУ(б)з - 61", "ИАСиД", 1], ["68987", "КН(б) - 61", "ИАСиД", 1], ["69093", "ЛА(б) - 61", "ИАСиД", 1], ["68981", "НД(б) - 61", "ИАСиД", 1], ["68978", "ПГС(б) - 61", "ИАСиД", 1], ["68980", "ПГС(б) - 62", "ИАСиД", 1], ["69212", "ПГС(б) - 63", "ИАСиД", 1], ["69072", "ПОАЖ(м) - 61", "ИАСиД", 1], ["69011", "ПОИТ(б)з - 61", "ИАСиД", 1], ["69006", "ПОЭО(б) - 61", "ИАСиД", 1], ["68968", "САД(б) - 61", "ИАСиД", 1], ["69048", "СН(м) - 61", "ИАСиД", 1], ["69049", "СТВ(м) - 61", "ИАСиД", 1], ["69047", "СТ(м) - 61", "ИАСиД", 1], ["69014", "СУЗ(с) - 61", "ИАСиД", 1], ["69044", "УЗР(м) - 61", "ИАСиД", 1], ["68664", "А(б) - 51", "ИАСиД", 2], ["68665", "А(б) - 52", "ИАСиД", 2], ["68798", "АГ(б)оз - 51", "ИАСиД", 2], ["68709", "А(м) - 51", "ИАСиД", 2], ["68666", "ДАС(б) - 51", "ИАСиД", 2], ["68938", "ДАС(б) - 52", "ИАСиД", 2], ["68797", "ДМД(б) - 51", "ИАСиД", 2], ["68659", "ДПИ(б) - 51", "ИАСиД", 2], ["68748", "ЗМУ(б)з - 51", "ИАСиД", 2], ["68809", "КН(б) - 51", "ИАСиД", 2], ["68772", "НД(б) - 51", "ИАСиД", 2], ["68675", "ПГС(б) - 51", "ИАСиД", 2], ["68676", "ПГС(б) - 52", "ИАСиД", 2], ["68944", "ПГС(б) - 53", "ИАСиД", 2], ["68732", "ПОИЗО(м) - 51", "ИАСиД", 2], ["68668", "ПОИТ(б) - 51", "ИАСиД", 2], ["68738", "ПОИТ(б)з - 51", "ИАСиД", 2], ["68667", "ПОЭО(б) - 51", "ИАСиД", 2], ["68678", "САД(б) - 51", "ИАСиД", 2], ["68711", "СН(м) - 51", "ИАСиД", 2], ["68822", "СН(м)з - 51", "ИАСиД", 2], ["68710", "СТВ(м) - 51", "ИАСиД", 2], ["68712", "СТ(м) - 51", "ИАСиД", 2], ["68823", "СТ(м)з - 51", "ИАСиД", 2], ["68805", "СУЗ(с) - 51", "ИАСиД", 2], ["68366", "А(б) - 41", "ИАСиД", 3], ["68367", "А(б) - 42", "ИАСиД", 3], ["68368", "ДАС(б) - 41", "ИАСиД", 3], ["68407", "Д(б) - 41", "ИАСиД", 3], ["68390", "Д(б)оз - 41", "ИАСиД", 3], ["68408", "ДПИ(б) - 41", "ИАСиД", 3], ["68471", "ЗМУ(б)з - 41", "ИАСиД", 3], ["68467", "КН(б) - 41", "ИАСиД", 3], ["68466", "НД(б) - 41", "ИАСиД", 3], ["68461", "ПГС(б) - 41", "ИАСиД", 3], ["68462", "ПГС(б) - 42", "ИАСиД", 3], ["68618", "ПГС(б) - 43", "ИАСиД", 3], ["68400", "ПОИТ(б) - 41", "ИАСиД", 3], ["68444", "ПОИТ(б)з - 41", "ИАСиД", 3], ["68401", "ПОЭО(б) - 41", "ИАСиД", 3], ["68421", "САД(б) - 41", "ИАСиД", 3], ["68448", "СН(м)з - 41", "ИАСиД", 3], ["68332", "СТВ(м) - 41", "ИАСиД", 3], ["68650", "СТВ(м)з - 41", "ИАСиД", 3], ["68449", "СТ(м)з - 41", "ИАСиД", 3], ["68469", "СУЗ(с) - 41", "ИАСиД", 3], ["66915", "А(б) - 31", "ИАСиД", 4], ["66916", "А(б) - 32", "ИАСиД", 4], ["66985", "ДАС(б) - 31", "ИАСиД", 4], ["66954", "Д(б) - 31", "ИАСиД", 4], ["66976", "Д(б)оз - 31", "ИАСиД", 4], ["66955", "ДПИ(б) - 31", "ИАСиД", 4], ["66982", "ЗМУ(б)з - 31", "ИАСиД", 4], ["68858", "КН(б) - 31", "ИАСиД", 4], ["68857", "НД(б) - 31", "ИАСиД", 4], ["68827", "ПГС(б) - 31", "ИАСиД", 4], ["68828", "ПГС(б) - 32", "ИАСиД", 4], ["66946", "ПОИТ(б) - 31", "ИАСиД", 4], ["67004", "ПОИТ(б)з - 31", "ИАСиД", 4], ["67037", "ПОЭО(б) - 31", "ИАСиД", 4], ["68829", "САД(б) - 31", "ИАСиД", 4], ["66899", "СУЗ(с) - 31", "ИАСиД", 4], ["66630", "А(б) - 21", "ИАСиД", 5], ["66631", "А(б) - 22", "ИАСиД", 5], ["66633", "ДАС(б) - 21", "ИАСиД", 5], ["66734", "Д(б)оз - 21", "ИАСиД", 5], ["66701", "ДОСП(б) - 21", "ИАСиД", 5], ["66781", "ЗМУ(б)з - 21", "ИАСиД", 5], ["68553", "ПГС(б) - 22", "ИАСиД", 5], ["66698", "ПОИТ(б) - 21", "ИАСиД", 5], ["66780", "ПОИТ(б)з - 21", "ИАСиД", 5], ["66659", "СУЗ(с) - 21", "ИАСиД", 5], ["66417", "ПОИТ(б)з - 11", "ИАСиД", 6], ["65573", "СУЗ(с) - 11", "ИАСиД", 6], ["64881", "СУЗ(с) - 01", "ИАСиД", 7], ["69100", "КЛ(м) - 61", "ИЛМК", 1], ["69028", "Лин(б) - 61", "ИЛМК", 1], ["69084", "Лин(м) - 61", "ИЛМК", 1], ["69106", "ЛМБ(б) - 61", "ИЛМК", 1], ["69117", "ЛПВЯка(б) - 61", "ИЛМК", 1], ["69118", "ЛПВЯкра(б) - 61", "ИЛМК", 1], ["69119", "ЛПВЯяа(б) - 61", "ИЛМК", 1], ["69196", "ЛПЕан(б) - 61", "ИЛМК", 1], ["69197", "ЛПЕаф(б) - 61", "ИЛМК", 1], ["69075", "ОФ(м) - 61", "ИЛМК", 1], ["69112", "ПОА(б) - 61", "ИЛМК", 1], ["69113", "ПОА(б) - 62", "ИЛМК", 1], ["69188", "ПОАН(б) - 61", "ИЛМК", 1], ["69187", "ПОАФ(б) - 61", "ИЛМК", 1], ["69073", "ПОИЯ(м) - 61", "ИЛМК", 1], ["69077", "ПОКР(б) - 61", "ИЛМК", 1], ["69007", "ПОРМ(б) - 61", "ИЛМК", 1], ["69008", "ПОРМ(б)з - 61", "ИЛМК", 1], ["69107", "ТМП(б)з - 61", "ИЛМК", 1], ["69001", "ФЛ(б) - 61", "ИЛМК", 1], ["68807", "Лин(б) - 51", "ИЛМК", 2], ["68808", "Лин(м) - 51", "ИЛМК", 2], ["68718", "ЛМК(м) - 51", "ИЛМК", 2], ["68783", "ЛПВЯка(б) - 51", "ИЛМК", 2], ["68784", "ЛПВЯкра(б) - 51", "ИЛМК", 2], ["68785", "ЛПВЯяа(б) - 51", "ИЛМК", 2], ["68786", "ЛПЕак(б) - 51", "ИЛМК", 2], ["68787", "ЛПЕан(б) - 51", "ИЛМК", 2], ["68788", "ЛПЕаф(б) - 51", "ИЛМК", 2], ["68811", "ОФ(м) - 51", "ИЛМК", 2], ["68671", "ПОАК(б) - 51", "ИЛМК", 2], ["68670", "ПОАФ(б) - 51", "ИЛМК", 2], ["68724", "ПОИЯ(м) - 51", "ИЛМК", 2], ["68669", "ПОРМ(б) - 51", "ИЛМК", 2], ["68741", "ПОРМ(б)з - 51", "ИЛМК", 2], ["68780", "ФЛ(б) - 51", "ИЛМК", 2], ["68409", "ЛПВЯка(б) - 41", "ИЛМК", 3], ["68630", "ЛПВЯка(б) - 42", "ИЛМК", 3], ["68411", "ЛПВЯкра(б) - 41", "ИЛМК", 3], ["68410", "ЛПВЯяа(б) - 41", "ИЛМК", 3], ["68413", "ЛПЕак(б) - 41", "ИЛМК", 3], ["68414", "ЛПЕан(б) - 41", "ИЛМК", 3], ["68415", "ЛПЕаф(б) - 41", "ИЛМК", 3], ["68396", "ПОАК(б) - 41", "ИЛМК", 3], ["68397", "ПОАН(б) - 41", "ИЛМК", 3], ["68398", "ПОАФ(б) - 41", "ИЛМК", 3], ["68399", "ПОРМ(б) - 41", "ИЛМК", 3], ["68443", "ПОРМ(б)з - 41", "ИЛМК", 3], ["68406", "ФЛ(б) - 41", "ИЛМК", 3], ["67028", "ЛПВЯка(б) - 31", "ИЛМК", 4], ["68053", "ЛПВЯка(б) - 32", "ИЛМК", 4], ["67029", "ЛПВЯкра(б) - 31", "ИЛМК", 4], ["67030", "ЛПВЯяа(б) - 31", "ИЛМК", 4], ["67031", "ЛПЕак(б) - 31", "ИЛМК", 4], ["67032", "ЛПЕан(б) - 31", "ИЛМК", 4], ["67033", "ЛПЕаф(б) - 31", "ИЛМК", 4], ["67020", "ПОАК(б) - 31", "ИЛМК", 4], ["67021", "ПОАН(б) - 31", "ИЛМК", 4], ["67022", "ПОАФ(б) - 31", "ИЛМК", 4], ["66950", "ПОРМ(б) - 31", "ИЛМК", 4], ["66974", "ПОРМ(б)з - 31", "ИЛМК", 4], ["66953", "ФЛ(б) - 31", "ИЛМК", 4], ["66720", "ПОАК(б) - 21", "ИЛМК", 5], ["67071", "ПОАК(б) - 22", "ИЛМК", 5], ["66721", "ПОАН(б) - 21", "ИЛМК", 5], ["66722", "ПОАФ(б) - 21", "ИЛМК", 5], ["66723", "ПОРМ(б) - 21", "ИЛМК", 5], ["66802", "ПОРМ(б)з - 21", "ИЛМК", 5], ["66428", "ПОРМ(б)з - 11", "ИЛМК", 6], ["69031", "Ж(б) - 61", "ИСПТиК", 1], ["69036", "ЗР(б) - 61", "ИСПТиК", 1], ["69052", "ПП(с) - 61", "ИСПТиК", 1], ["69109", "РСО(б) - 61", "ИСПТиК", 1], ["69037", "РСО(б)оз - 61", "ИСПТиК", 1], ["69110", "СКСТ(б) - 61", "ИСПТиК", 1], ["69111", "СКСТчу(б) - 61", "ИСПТиК", 1], ["69022", "СР(б) - 61", "ИСПТиК", 1], ["68729", "АИ(м) - 51", "ИСПТиК", 2], ["68774", "Ж(б) - 51", "ИСПТиК", 2], ["68758", "Ж(б)з - 51", "ИСПТиК", 2], ["68777", "ЗР(б) - 51", "ИСПТиК", 2], ["68753", "ИМК(б)з - 51", "ИСПТиК", 2], ["68707", "ПП(с) - 51", "ИСПТиК", 2], ["68775", "РСО(б) - 51", "ИСПТиК", 2], ["68733", "РСО(б)оз - 51", "ИСПТиК", 2], ["68776", "СКСТ(б) - 51", "ИСПТиК", 2], ["68957", "СКСТчу(б) - 52", "ИСПТиК", 2], ["68826", "СР(б) - 51", "ИСПТиК", 2], ["68752", "СР(б)з - 51", "ИСПТиК", 2], ["68768", "СР(м)з - 51", "ИСПТиК", 2], ["68750", "Т(б)з - 51", "ИСПТиК", 2], ["68378", "Ж(б) - 41", "ИСПТиК", 3], ["68433", "Ж(б)з - 41", "ИСПТиК", 3], ["68376", "ЗР(б) - 41", "ИСПТиК", 3], ["68485", "ИМК(б)з - 41", "ИСПТиК", 3], ["68326", "ПП(с) - 41", "ИСПТиК", 3], ["68377", "РСО(б) - 41", "ИСПТиК", 3], ["68389", "РСО(б)оз - 41", "ИСПТиК", 3], ["68379", "СКСТ(б) - 41", "ИСПТиК", 3], ["68374", "СР(б) - 41", "ИСПТиК", 3], ["68431", "СР(б)з - 41", "ИСПТиК", 3], ["68453", "СР(м)з - 41", "ИСПТиК", 3], ["68435", "Т(б)з - 41", "ИСПТиК", 3], ["66931", "Ж(б) - 31", "ИСПТиК", 4], ["66972", "Ж(б)з - 31", "ИСПТиК", 4], ["66929", "ЗР(б) - 31", "ИСПТиК", 4], ["66901", "ПП(с) - 31", "ИСПТиК", 4], ["66930", "РСО(б) - 31", "ИСПТиК", 4], ["66975", "РСО(б)оз - 31", "ИСПТиК", 4], ["68183", "РСОиэп(б)з - 31", "ИСПТиК", 4], ["68179", "РСОиэп(б)оз - 31", "ИСПТиК", 4], ["66932", "СКСТ(б) - 31", "ИСПТиК", 4], ["66927", "СР(б) - 31", "ИСПТиК", 4], ["66971", "СР(б)з - 31", "ИСПТиК", 4], ["66729", "ПП(с) - 21", "ИСПТиК", 5], ["66670", "РСО(б)оз - 21", "ИСПТиК", 5], ["68184", "РСОиэп(б)з - 21", "ИСПТиК", 5], ["68180", "РСОиэп(б)оз - 21", "ИСПТиК", 5], ["66671", "СКСТ(б) - 21", "ИСПТиК", 5], ["66787", "СР(б)з - 21", "ИСПТиК", 5], ["68995", "ГМУ(б) - 61", "ИЭУ", 1], ["69060", "ГМУ(м)оз - 61", "ИЭУ", 1], ["69121", "МБИчу(б) - 61", "ИЭУ", 1], ["69122", "ММ(б) - 61", "ИЭУ", 1], ["69059", "ММ(м) - 61", "ИЭУ", 1], ["69091", "ПИМЭ(б) - 61", "ИЭУ", 1], ["68973", "ПИЭ(б) - 61", "ИЭУ", 1], ["68988", "ПИЭ(б)з - 61", "ИЭУ", 1], ["69045", "ПИЭ(м) - 61", "ИЭУ", 1], ["69103", "СУЭК(с)з - 61", "ИЭУ", 1], ["69053", "ТД(с) - 61", "ИЭУ", 1], ["69211", "ТД(с) - 62", "ИЭУ", 1], ["69033", "УБ(б) - 61", "ИЭУ", 1], ["68997", "ФК(б) - 61", "ИЭУ", 1], ["68998", "ФК(б) - 62", "ИЭУ", 1], ["69099", "ФК(б)оз - 61", "ИЭУ", 1], ["69062", "ФК(м)з - 61", "ИЭУ", 1], ["69051", "ФТ(м) - 61", "ИЭУ", 1], ["68690", "ГМУ(б) - 51", "ИЭУ", 2], ["68734", "ГМУ(м)оз - 51", "ИЭУ", 2], ["69184", "ЛГчу(б) - 51", "ИЭУ", 2], ["68789", "МБИ(б) - 51", "ИЭУ", 2], ["68818", "МБИсвсху(б) - 51", "ИЭУ", 2], ["68819", "МБИсвсху(б) - 52", "ИЭУ", 2], ["68956", "МБИчу(б) - 51", "ИЭУ", 2], ["69216", "МБИчу(б) - 52", "ИЭУ", 2], ["68728", "ММ(м) - 51", "ИЭУ", 2], ["68684", "ПИЭ(б) - 51", "ИЭУ", 2], ["68685", "ПИЭ(б) - 52", "ИЭУ", 2], ["68744", "ПИЭ(б)з - 51", "ИЭУ", 2], ["68715", "ПИЭ(м) - 51", "ИЭУ", 2], ["68949", "СУЭК(с)з - 51", "ИЭУ", 2], ["68825", "СУЭК(с)зу - 51", "ИЭУ", 2], ["68806", "ТД(с) - 51", "ИЭУ", 2], ["68928", "ТД(с) - 52", "ИЭУ", 2], ["68793", "ТД(с)з - 51", "ИЭУ", 2], ["68953", "УАБСчу(б) - 51", "ИЭУ", 2], ["68778", "УБ(б) - 51", "ИЭУ", 2], ["68740", "УБ(б)оз - 51", "ИЭУ", 2], ["68771", "ФАНК(м)з - 51", "ИЭУ", 2], ["68691", "ФК(б) - 51", "ИЭУ", 2], ["68945", "ФК(б)оз - 51", "ИЭУ", 2], ["68813", "ФТ(м) - 51", "ИЭУ", 2], ["68705", "ЭБ(с) - 51", "ИЭУ", 2], ["68479", "ГМУ(б) - 41", "ИЭУ", 3], ["68482", "ГМУ(м)оз - 41", "ИЭУ", 3], ["68412", "МБИ(б) - 41", "ИЭУ", 3], ["68624", "МБИ(б) - 42", "ИЭУ", 3], ["68473", "МБИсвсху(б) - 41", "ИЭУ", 3], ["68474", "МБИсвсху(б) - 42", "ИЭУ", 3], ["68392", "ММ(м)оз - 41", "ИЭУ", 3], ["68491", "ПИ(б) - 41", "ИЭУ", 3], ["68372", "ПИЭ(б) - 41", "ИЭУ", 3], ["68426", "ПИЭ(б)з - 41", "ИЭУ", 3], ["68625", "СУЭК(с)з - 41", "ИЭУ", 3], ["68502", "СУЭК(с)зу - 41", "ИЭУ", 3], ["68492", "ТД(с) - 41", "ИЭУ", 3], ["68547", "ТД(с)з - 41", "ИЭУ", 3], ["68468", "УАБС(б) - 41", "ИЭУ", 3], ["68634", "УАБСшти(б) - 41", "ИЭУ", 3], ["68490", "УБ(б) - 41", "ИЭУ", 3], ["68546", "УБ(б)оз - 41", "ИЭУ", 3], ["68393", "УПЕ(м)оз - 41", "ИЭУ", 3], ["68422", "ФК(б) - 41", "ИЭУ", 3], ["68486", "ФК(м)з - 41", "ИЭУ", 3], ["68323", "ЭБ(с) - 41", "ИЭУ", 3], ["68088", "ГКУиэп(б) - 31", "ИЭУ", 4], ["66941", "МБИ(б) - 31", "ИЭУ", 4], ["68066", "МБИ(б) - 32", "ИЭУ", 4], ["68077", "МБИциря(б) - 31", "ИЭУ", 4], ["68247", "МБИциря(б) - 32", "ИЭУ", 4], ["68248", "МБИциря(б) - 33", "ИЭУ", 4], ["68249", "МБИциря(б) - 34", "ИЭУ", 4], ["68092", "МЭиэп(б) - 31", "ИЭУ", 4], ["68089", "ПИиэп(б) - 31", "ИЭУ", 4], ["66920", "ПИЭ(б) - 31", "ИЭУ", 4], ["66967", "ПИЭ(б)з - 31", "ИЭУ", 4], ["68115", "ТДиэп(с) - 31", "ИЭУ", 4], ["68224", "ТДиэп(с)з - 31", "ИЭУ", 4], ["68096", "ФКиэп(б) - 31", "ИЭУ", 4], ["68234", "ЭБиэп(с)з - 31", "ИЭУ", 4], ["66896", "ЭБ(с) - 31", "ИЭУ", 4], ["67001", "ЭП(б) - 31", "ИЭУ", 4], ["66785", "ПИЭ(б)з - 21", "ИЭУ", 5], ["68116", "ТДиэп(с) - 21", "ИЭУ", 5], ["68225", "ТДиэп(с)з - 21", "ИЭУ", 5], ["68232", "ТДиэп(с)зу - 11", "ИЭУ", 5], ["68112", "ЭБиэп(с) - 21", "ИЭУ", 5], ["68235", "ЭБиэп(с)з - 21", "ИЭУ", 5], ["66594", "ЭБ(с) - 21", "ИЭУ", 5], ["66595", "ЭБ(с) - 22", "ИЭУ", 5], ["68226", "ТДиэп(с)з - 11", "ИЭУ", 6], ["68243", "ЭБиэп(с)зу - 11", "ИЭУ", 6], ["68244", "ЭБиэп(с)зу - 12", "ИЭУ", 6], ["68278", "ЭБиэп(с)зу - 13", "ИЭУ", 6], ["69173", "ПВГ - 61", "ОМО", 1], ["69177", "ПВЭ - 61", "ОМО", 1], ["69179", "РЯ (А1-В1) - 61", "ОМО", 1], ["69178", "РЯ (А2-В1) - 61", "ОМО", 1], ["69180", "РЯ(В1-В2) - 61", "ОМО", 1], ["69134", "АД(а) - 61", "ПКВК", 1], ["69149", "ВИ(а) - 61", "ПКВК", 1], ["69141", "ГТ(а) - 61", "ПКВК", 1], ["69130", "ГЭ(а) - 61", "ПКВК", 1], ["69189", "Ж(а) - 61", "ПКВК", 1], ["69129", "ЗКМ(а) - 61", "ПКВК", 1], ["69136", "ИБ(а) - 61", "ПКВК", 1], ["69151", "ИДА(а) - 61", "ПКВК", 1], ["69127", "ИИ(а) - 61", "ПКВК", 1], ["69150", "ИК(а) - 61", "ПКВК", 1], ["69140", "ЛП(а) - 61", "ПКВК", 1], ["69144", "ЛПТ(а) - 61", "ПКВК", 1], ["69201", "М(а) - 61", "ПКВК", 1], ["69139", "ММ(а) - 61", "ПКВК", 1], ["69126", "ММП(а) - 61", "ПКВК", 1], ["69148", "ОИ(а) - 61", "ПКВК", 1], ["69200", "ОПИ(а) - 61", "ПКВК", 1], ["69146", "ОПЛ(а) - 61", "ПКВК", 1], ["69145", "ПН(а) - 61", "ПКВК", 1], ["69147", "ПП(а) - 61", "ПКВК", 1], ["69205", "РОЭ(а) - 61", "ПКВК", 1], ["69135", "САУ(а) - 61", "ПКВК", 1], ["69132", "СК(а) - 61", "ПКВК", 1], ["69133", "СМИ(а) - 61", "ПКВК", 1], ["69198", "ССИ(а) - 61", "ПКВК", 1], ["69204", "СУ(а) - 61", "ПКВК", 1], ["69131", "ТИА(а) - 61", "ПКВК", 1], ["69154", "ТЛП(а) - 61", "ПКВК", 1], ["69138", "ТМ(а) - 61", "ПКВК", 1], ["69199", "ТОВ(а) - 61", "ПКВК", 1], ["69202", "ТПО(а) - 61", "ПКВК", 1], ["69142", "ТС(а) - 61", "ПКВК", 1], ["69137", "ТТС(а) - 61", "ПКВК", 1], ["69125", "ТФ(а) - 61", "ПКВК", 1], ["69206", "УК(а) - 61", "ПКВК", 1], ["69203", "Ф(а) - 61", "ПКВК", 1], ["69143", "ЭАТ(а) - 61", "ПКВК", 1], ["69128", "ЭТН(а) - 61", "ПКВК", 1], ["68843", "АД(а) - 51", "ПКВК", 2], ["68839", "БТ(а) - 51", "ПКВК", 2], ["68926", "ВИ(а) - 51", "ПКВК", 2], ["68851", "ГТ(а) - 51", "ПКВК", 2], ["68913", "ГЯ(а) - 51", "ПКВК", 2], ["68847", "ИБ(а) - 51", "ПКВК", 2], ["68915", "ИДА(а) - 51", "ПКВК", 2], ["68904", "ИК(а) - 51", "ПКВК", 2], ["68845", "ИС(а) - 51", "ПКВК", 2], ["68849", "ЛП(а) - 51", "ПКВК", 2], ["68854", "ЛПТ(а) - 51", "ПКВК", 2], ["68902", "М(а) - 51", "ПКВК", 2], ["68850", "ММ(а) - 51", "ПКВК", 2], ["68908", "ОИ(а) - 51", "ПКВК", 2], ["68910", "ОПИ(а) - 51", "ПКВК", 2], ["68855", "ОПЛ(а) - 51", "ПКВК", 2], ["68890", "ПН(а) - 51", "ПКВК", 2], ["68856", "ПП(а) - 51", "ПКВК", 2], ["68912", "РЛ(а) - 51", "ПКВК", 2], ["68914", "РОЭ(а) - 51", "ПКВК", 2], ["68846", "САУ(а) - 51", "ПКВК", 2], ["68841", "СК(а) - 51", "ПКВК", 2], ["68842", "СМИ(а) - 51", "ПКВК", 2], ["68906", "ССИ(а) - 51", "ПКВК", 2], ["68907", "СУ(а) - 51", "ПКВК", 2], ["68844", "ТИА(а) - 51", "ПКВК", 2], ["68911", "ТОВ(а) - 51", "ПКВК", 2], ["68903", "ТПО(а) - 51", "ПКВК", 2], ["68852", "ТС(а) - 51", "ПКВК", 2], ["68960", "ТТС(а) - 51", "ПКВК", 2], ["68909", "ФА(а) - 51", "ПКВК", 2], ["68853", "ЭАТ(а) - 51", "ПКВК", 2], ["68840", "ЭТН(а) - 51", "ПКВК", 2], ["68493", "АД(а) - 41", "ПКВК", 3], ["68512", "БТ(а) - 41", "ПКВК", 3], ["68533", "ГТ(а) - 41", "ПКВК", 3], ["68541", "ЛПТ(а) - 41", "ПКВК", 3], ["68496", "ММ(а) - 41", "ПКВК", 3], ["68532", "ПП(а) - 41", "ПКВК", 3], ["68531", "СУ(а) - 41", "ПКВК", 3], ["68506", "ТМ(а) - 41", "ПКВК", 3], ["68500", "ТПО(а) - 41", "ПКВК", 3], ["68540", "ТС(а) - 41", "ПКВК", 3], ["68517", "ТФ(а) - 41", "ПКВК", 3], ["68497", "ЭАТ(а) - 41", "ПКВК", 3], ["68514", "ЭБН(а) - 41", "ПКВК", 3], ["68513", "ЭТН(а) - 41", "ПКВК", 3], ["69012", "ПОБГ(б)з - 61", "Пединститут", 1], ["69067", "ПОБО(м)з - 61", "Пединститут", 1], ["69010", "ПОБХ(б) - 61", "Пединститут", 1], ["69019", "ПОДЛ(б)з - 61", "Пединститут", 1], ["69065", "ПОДО(м)з - 61", "Пединститут", 1], ["69068", "ПОИИ(м)з - 61", "Пединститут", 1], ["69085", "ПОИМО(б) - 61", "Пединститут", 1], ["69020", "ПОИО(б) - 61", "Пединститут", 1], ["69021", "ПОИО(б)з - 61", "Пединститут", 1], ["69009", "ПОИФ(б) - 61", "Пединститут", 1], ["68999", "ПОМИ(б) - 61", "Пединститут", 1], ["69000", "ПОМИ(б)з - 61", "Пединститут", 1], ["69013", "ПОНОД(б) - 61", "Пединститут", 1], ["69015", "ПОНОД(б)з - 61", "Пединститут", 1], ["69066", "ПОНО(м)з - 61", "Пединститут", 1], ["69064", "ПОП(м)з - 61", "Пединститут", 1], ["69071", "ПОПО(м) - 61", "Пединститут", 1], ["69005", "ПОФК(б) - 61", "Пединститут", 1], ["69114", "ПОФК(б)з - 61", "Пединститут", 1], ["69070", "ПОФК(м) - 61", "Пединститут", 1], ["69027", "ППО(б) - 61", "Пединститут", 1], ["68996", "ПС(б) - 61", "Пединститут", 1], ["69082", "ПС(м)оз - 61", "Пединститут", 1], ["69026", "ПСП(б) - 61", "Пединститут", 1], ["69080", "ПСП(б)з - 61", "Пединститут", 1], ["69025", "СОЛ(б) - 61", "Пединститут", 1], ["69024", "СОО(б)з - 61", "Пединститут", 1], ["69069", "ТИИ(м) - 61", "Пединститут", 1], ["68706", "ИАТ(м) - 51", "Пединститут", 2], ["68745", "ПОБГ(б)з - 51", "Пединститут", 2], ["68763", "ПОБЖ(м)з - 51", "Пединститут", 2], ["68767", "ПОБО(м)з - 51", "Пединститут", 2], ["68673", "ПОБХ(б) - 51", "Пединститут", 2], ["68742", "ПОДЛ(б)з - 51", "Пединститут", 2], ["68761", "ПОДО(м)з - 51", "Пединститут", 2], ["68766", "ПОИИ(м)з - 51", "Пединститут", 2], ["68661", "ПОИО(б) - 51", "Пединститут", 2], ["68662", "ПОИО(б) - 52", "Пединститут", 2], ["68737", "ПОИО(б)з - 51", "Пединститут", 2], ["68674", "ПОИФ(б) - 51", "Пединститут", 2], ["68677", "ПОМИ(б) - 51", "Пединститут", 2], ["68746", "ПОМИ(б)з - 51", "Пединститут", 2], ["68672", "ПОНОД(б) - 51", "Пединститут", 2], ["68743", "ПОНОД(б)з - 51", "Пединститут", 2], ["68764", "ПОНО(м)з - 51", "Пединститут", 2], ["68762", "ПОП(м)з - 51", "Пединститут", 2], ["68730", "ПОПО(м) - 51", "Пединститут", 2], ["68814", "ПОТИ(б) - 51", "Пединститут", 2], ["68660", "ПОФК(б) - 51", "Пединститут", 2], ["68736", "ПОФК(б)з - 51", "Пединститут", 2], ["68731", "ПОФК(м) - 51", "Пединститут", 2], ["68689", "ППО(б) - 51", "Пединститут", 2], ["68755", "ППО(б)з - 51", "Пединститут", 2], ["68695", "ПС(б) - 51", "Пединститут", 2], ["68727", "ПС(м) - 51", "Пединститут", 2], ["68739", "ПС(м)оз - 51", "Пединститут", 2], ["68941", "ПС(м)оз - 52", "Пединститут", 2], ["68688", "ПСП(б) - 51", "Пединститут", 2], ["68756", "ПСП(б)з - 51", "Пединститут", 2], ["68681", "СОЛ(б) - 51", "Пединститут", 2], ["68942", "СОЛ(б) - 52", "Пединститут", 2], ["68747", "СОО(б)з - 51", "Пединститут", 2], ["68796", "ТИИ(м) - 51", "Пединститут", 2], ["68735", "УпО(м)оз - 51", "Пединститут", 2], ["68440", "ПОБГ(б)з - 41", "Пединститут", 3], ["68455", "ПОБО(м)з - 41", "Пединститут", 3], ["68384", "ПОБХ(б) - 41", "Пединститут", 3], ["68395", "ПОДЛ(б) - 41", "Пединститут", 3], ["68442", "ПОДЛ(б)з - 41", "Пединститут", 3], ["68460", "ПОДО(м)з - 41", "Пединститут", 3], ["68456", "ПОИИ(м)з - 41", "Пединститут", 3], ["68402", "ПОИО(б) - 41", "Пединститут", 3], ["68403", "ПОИО(б) - 42", "Пединститут", 3], ["68445", "ПОИО(б)з - 41", "Пединститут", 3], ["68458", "ПОМДО(м)з - 41", "Пединститут", 3], ["68382", "ПОМИ(б) - 41", "Пединститут", 3], ["68439", "ПОМИ(б)з - 41", "Пединститут", 3], ["68385", "ПОНОД(б) - 41", "Пединститут", 3], ["68441", "ПОНОД(б)з - 41", "Пединститут", 3], ["68459", "ПОП(м)з - 41", "Пединститут", 3], ["68404", "ПОФК(б) - 41", "Пединститут", 3], ["68446", "ПОФК(б)з - 41", "Пединститут", 3], ["68380", "ППО(б) - 41", "Пединститут", 3], ["68436", "ППО(б)з - 41", "Пединститут", 3], ["68373", "ПС(б) - 41", "Пединститут", 3], ["68391", "ПС(м)оз - 41", "Пединститут", 3], ["68437", "ПСП(б)з - 41", "Пединститут", 3], ["68381", "СОЛ(б) - 41", "Пединститут", 3], ["68438", "СОО(б)з - 41", "Пединститут", 3], ["68394", "УпО(м)оз - 41", "Пединститут", 3], ["67002", "ПОБГ(б)з - 31", "Пединститут", 4], ["66943", "ПОБХ(б) - 31", "Пединститут", 4], ["66951", "ПОДЛ(б) - 31", "Пединститут", 4], ["66973", "ПОДЛ(б)з - 31", "Пединститут", 4], ["66947", "ПОИО(б) - 31", "Пединститут", 4], ["68050", "ПОИО(б) - 32", "Пединститут", 4], ["67027", "ПОИО(б)з - 31", "Пединститут", 4], ["66945", "ПОИФ(б) - 31", "Пединститут", 4], ["66944", "ПОМИ(б) - 31", "Пединститут", 4], ["66983", "ПОМИ(б)з - 31", "Пединститут", 4], ["66952", "ПОНОД(б) - 31", "Пединститут", 4], ["67003", "ПОНОД(б)з - 31", "Пединститут", 4], ["66948", "ПОФК(б) - 31", "Пединститут", 4], ["67038", "ПОФК(б)з - 31", "Пединститут", 4], ["66942", "ППО(б) - 31", "Пединститут", 4], ["67026", "ППО(б)з - 31", "Пединститут", 4], ["68075", "ППО(б)з - 32", "Пединститут", 4], ["66926", "ПС(б) - 31", "Пединститут", 4], ["67014", "ПСП(б)з - 31", "Пединститут", 4], ["66957", "СОЛ(б) - 31", "Пединститут", 4], ["67044", "СОО(б)з - 31", "Пединститут", 4], ["66813", "ПОБГ(б)з - 21", "Пединститут", 5], ["66695", "ПОБХ(б) - 21", "Пединститут", 5], ["66706", "ПОДЛ(б) - 21", "Пединститут", 5], ["66794", "ПОДЛ(б)з - 21", "Пединститут", 5], ["66688", "ПОИО(б) - 21", "Пединститут", 5], ["66792", "ПОИО(б)з - 21", "Пединститут", 5], ["66694", "ПОИФ(б) - 21", "Пединститут", 5], ["66693", "ПОМИ(б) - 21", "Пединститут", 5], ["66793", "ПОМИ(б)з - 21", "Пединститут", 5], ["66704", "ПОНОЛ(б) - 21", "Пединститут", 5], ["66797", "ПОНОЛ(б)з - 21", "Пединститут", 5], ["66717", "ПОФК(б) - 21", "Пединститут", 5], ["66801", "ПОФК(б)з - 21", "Пединститут", 5], ["66878", "ППО(б)з - 21", "Пединститут", 5], ["66798", "ПСП(б)з - 21", "Пединститут", 5], ["66811", "СОО(б)з - 21", "Пединститут", 5], ["66432", "ПОБГ(б)з - 11", "Пединститут", 6], ["66420", "ПОДЛ(б)з - 11", "Пединститут", 6], ["66117", "ПОДЛ(б)з - 81", "Пединститут", 6], ["66418", "ПОИО(б)з - 11", "Пединститут", 6], ["66431", "ПОМИ(б)з - 11", "Пединститут", 6], ["66114", "ПОНОД(б)з - 81", "Пединститут", 6], ["66422", "ПОНОЛ(б)з - 11", "Пединститут", 6], ["66429", "ПОФК(б)з - 11", "Пединститут", 6], ["69164", "АБД(м) - 61", "ПОЛИТЕХ", 1], ["69076", "АКФС(б) - 61", "ПОЛИТЕХ", 1], ["68990", "АС(б)з - 61", "ПОЛИТЕХ", 1], ["69054", "В(с) - 61", "ПОЛИТЕХ", 1], ["69016", "ГД(с) - 61", "ПОЛИТЕХ", 1], ["69017", "ГД(с)з - 61", "ПОЛИТЕХ", 1], ["68977", "ЗЧС(б) - 61", "ПОЛИТЕХ", 1], ["69094", "ЗЧС(б)з - 61", "ПОЛИТЕХ", 1], ["69039", "ЗЧС(м) - 61", "ПОЛИТЕХ", 1], ["69168", "ИПМ(м) - 61", "ПОЛИТЕХ", 1], ["68971", "ИС(б) - 61", "ПОЛИТЕХ", 1], ["68970", "ИТД(б) - 61", "ПОЛИТЕХ", 1], ["69092", "КБП(с) - 61", "ПОЛИТЕХ", 1], ["69058", "КБТ(м) - 61", "ПОЛИТЕХ", 1], ["68992", "КСП(б) - 61", "ПОЛИТЕХ", 1], ["68969", "КСТ(б) - 61", "ПОЛИТЕХ", 1], ["69046", "КСТ(м) - 61", "ПОЛИТЕХ", 1], ["68994", "ЛИ(б) - 61", "ПОЛИТЕХ", 1], ["68989", "ЛТП(б) - 61", "ПОЛИТЕХ", 1], ["69097", "ЛТП(б)з - 61", "ПОЛИТЕХ", 1], ["69165", "МИТ(м) - 61", "ПОЛИТЕХ", 1], ["69055", "НТС(с)з - 61", "ПОЛИТЕХ", 1], ["68984", "ОНГ(б) - 61", "ПОЛИТЕХ", 1], ["69042", "ОНГ(м) - 61", "ПОЛИТЕХ", 1], ["69018", "ОПИ(с)з - 61", "ПОЛИТЕХ", 1], ["68979", "ПВ(б)оз - 61", "ПОЛИТЕХ", 1], ["68972", "ПИА(б) - 61", "ПОЛИТЕХ", 1], ["69043", "ПИИ(м) - 61", "ПОЛИТЕХ", 1], ["68982", "ПО(б) - 61", "ПОЛИТЕХ", 1], ["68983", "ПО(б) - 62", "ПОЛИТЕХ", 1], ["69098", "РБС(б)з - 61", "ПОЛИТЕХ", 1], ["69041", "РТК(м) - 61", "ПОЛИТЕХ", 1], ["69030", "СНК(б)з - 61", "ПОЛИТЕХ", 1], ["68991", "ТИН(б) - 61", "ПОЛИТЕХ", 1], ["68974", "ТОИП(б) - 61", "ПОЛИТЕХ", 1], ["69108", "ТОИП(б)з - 61", "ПОЛИТЕХ", 1], ["69208", "ТПЛА(с) - 61", "ПОЛИТЕХ", 1], ["68985", "ТПН(б) - 61", "ПОЛИТЕХ", 1], ["68993", "ТХОМ(б) - 61", "ПОЛИТЕХ", 1], ["69167", "УТС(м) - 61", "ПОЛИТЕХ", 1], ["69040", "ХТ(м) - 61", "ПОЛИТЕХ", 1], ["69056", "ЭАТ(м) - 61", "ПОЛИТЕХ", 1], ["69057", "ЭАТ(м)з - 61", "ПОЛИТЕХ", 1], ["68966", "ЭБЗ(б) - 61", "ПОЛИТЕХ", 1], ["68714", "АБД(м) - 51", "ПОЛИТЕХ", 2], ["68751", "АС(б)з - 51", "ПОЛИТЕХ", 2], ["68704", "В(с) - 51", "ПОЛИТЕХ", 2], ["68703", "ГД(с) - 51", "ПОЛИТЕХ", 2], ["68757", "ГД(с)з - 51", "ПОЛИТЕХ", 2], ["68696", "ЗЧС(б) - 51", "ПОЛИТЕХ", 2], ["68952", "ЗЧС(б) - 52", "ПОЛИТЕХ", 2], ["68792", "ЗЧС(б)з - 51", "ПОЛИТЕХ", 2], ["68721", "ЗЧС(м) - 51", "ПОЛИТЕХ", 2], ["68697", "ИНАГ(б) - 51", "ПОЛИТЕХ", 2], ["68955", "ИНАГ(б) - 52", "ПОЛИТЕХ", 2], ["68722", "ИПМ(м) - 51", "ПОЛИТЕХ", 2], ["68682", "ИС(б) - 51", "ПОЛИТЕХ", 2], ["68803", "ИСС(б) - 51", "ПОЛИТЕХ", 2], ["68658", "ИСФ(б) - 51", "ПОЛИТЕХ", 2], ["68680", "ИТД(б) - 51", "ПОЛИТЕХ", 2], ["68804", "ИУТС(б) - 51", "ПОЛИТЕХ", 2], ["68702", "КБ(с) - 51", "ПОЛИТЕХ", 2], ["68726", "КБТ(м) - 51", "ПОЛИТЕХ", 2], ["68769", "КБТ(м)з - 51", "ПОЛИТЕХ", 2], ["68795", "КСП(б) - 51", "ПОЛИТЕХ", 2], ["68679", "КСТ(б) - 51", "ПОЛИТЕХ", 2], ["68713", "КСТ(м) - 51", "ПОЛИТЕХ", 2], ["68698", "ЛИ(б) - 51", "ПОЛИТЕХ", 2], ["68950", "ЛИ(б) - 52", "ПОЛИТЕХ", 2], ["68701", "ЛТП(б) - 51", "ПОЛИТЕХ", 2], ["68951", "ЛТП(б) - 52", "ПОЛИТЕХ", 2], ["68749", "ЛТП(б)з - 51", "ПОЛИТЕХ", 2], ["68717", "МИТ(м) - 51", "ПОЛИТЕХ", 2], ["68760", "НТС(с)з - 51", "ПОЛИТЕХ", 2], ["68692", "ОНГ(б) - 51", "ПОЛИТЕХ", 2], ["68719", "ОНГ(м) - 51", "ПОЛИТЕХ", 2], ["68759", "ОПИ(с)з - 51", "ПОЛИТЕХ", 2], ["68812", "ПВ(б)оз - 51", "ПОЛИТЕХ", 2], ["68683", "ПИА(б) - 51", "ПОЛИТЕХ", 2], ["68716", "ПИИ(м) - 51", "ПОЛИТЕХ", 2], ["68686", "ПО(б) - 51", "ПОЛИТЕХ", 2], ["68687", "ПО(б) - 52", "ПОЛИТЕХ", 2], ["68865", "РТК(м) - 51", "ПОЛИТЕХ", 2], ["68754", "СНК(б)з - 51", "ПОЛИТЕХ", 2], ["68700", "ТИН(б) - 51", "ПОЛИТЕХ", 2], ["68694", "ТОИП(б) - 51", "ПОЛИТЕХ", 2], ["68954", "ТОИП(б) - 52", "ПОЛИТЕХ", 2], ["68919", "ТОИП(б)з - 51", "ПОЛИТЕХ", 2], ["68901", "ТПЛА(с) - 51", "ПОЛИТЕХ", 2], ["68693", "ТПН(б) - 51", "ПОЛИТЕХ", 2], ["68791", "ТПН(б)з - 51", "ПОЛИТЕХ", 2], ["68699", "ТХОМ(б) - 51", "ПОЛИТЕХ", 2], ["68725", "УТС(м) - 51", "ПОЛИТЕХ", 2], ["68708", "ФКС(м) - 51", "ПОЛИТЕХ", 2], ["68720", "ХТ(м) - 51", "ПОЛИТЕХ", 2], ["68723", "ЭАТ(м) - 51", "ПОЛИТЕХ", 2], ["68765", "ЭАТ(м)з - 51", "ПОЛИТЕХ", 2], ["68663", "ЭБЗ(б) - 51", "ПОЛИТЕХ", 2], ["68430", "АС(б)з - 41", "ПОЛИТЕХ", 3], ["68544", "ГД(с) - 41", "ПОЛИТЕХ", 3], ["68548", "ГД(с)з - 41", "ПОЛИТЕХ", 3], ["68318", "ЗЧС(б) - 41", "ПОЛИТЕХ", 3], ["68427", "ЗЧС(б)з - 41", "ПОЛИТЕХ", 3], ["68480", "ИНАГ(б) - 41", "ПОЛИТЕХ", 3], ["68370", "ИС(б) - 41", "ПОЛИТЕХ", 3], ["68364", "ИСФ(б) - 41", "ПОЛИТЕХ", 3], ["68478", "ИТД(б) - 41", "ПОЛИТЕХ", 3], ["68312", "ИУС(б) - 41", "ПОЛИТЕХ", 3], ["68640", "ИУС(б) - 42", "ПОЛИТЕХ", 3], ["68322", "КБ(с) - 41", "ПОЛИТЕХ", 3], ["68452", "КБТ(м)з - 41", "ПОЛИТЕХ", 3], ["68369", "КСТ(б) - 41", "ПОЛИТЕХ", 3], ["68420", "ЛИ(б) - 41", "ПОЛИТЕХ", 3], ["68639", "ЛИ(б) - 42", "ПОЛИТЕХ", 3], ["68319", "ЛТП(б) - 41", "ПОЛИТЕХ", 3], ["68428", "ЛТП(б)з - 41", "ПОЛИТЕХ", 3], ["68315", "МТС(б) - 41", "ПОЛИТЕХ", 3], ["68447", "НТС(с)з - 41", "ПОЛИТЕХ", 3], ["68316", "ОНГ(б) - 41", "ПОЛИТЕХ", 3], ["68550", "ОПИ(с)з - 41", "ПОЛИТЕХ", 3], ["68371", "ПИА(б) - 41", "ПОЛИТЕХ", 3], ["68363", "ПМ(б) - 41", "ПОЛИТЕХ", 3], ["68314", "ПО(б) - 41", "ПОЛИТЕХ", 3], ["68429", "СДМ(б)з - 41", "ПОЛИТЕХ", 3], ["68434", "СНК(б)з - 41", "ПОЛИТЕХ", 3], ["68477", "ТИН(б) - 41", "ПОЛИТЕХ", 3], ["68519", "ТОИП(б) - 41", "ПОЛИТЕХ", 3], ["68649", "ТОИП(б)з - 41", "ПОЛИТЕХ", 3], ["68622", "ТПЛА(с) - 41", "ПОЛИТЕХ", 3], ["68317", "ТПН(б) - 41", "ПОЛИТЕХ", 3], ["68463", "ТПН(б)з - 41", "ПОЛИТЕХ", 3], ["68311", "ТХОМ(б) - 41", "ПОЛИТЕХ", 3], ["68321", "ЦМК(б) - 41", "ПОЛИТЕХ", 3], ["68451", "ЭАТ(м)з - 41", "ПОЛИТЕХ", 3], ["68365", "ЭБЗ(б) - 41", "ПОЛИТЕХ", 3], ["66922", "ААХ(б) - 31", "ПОЛИТЕХ", 4], ["67045", "АС(б)з - 31", "ПОЛИТЕХ", 4], ["66898", "ГД(с) - 31", "ПОЛИТЕХ", 4], ["66999", "ГД(с)з - 31", "ПОЛИТЕХ", 4], ["66917", "ЗЧС(б) - 31", "ПОЛИТЕХ", 4], ["66968", "ЗЧС(б)з - 31", "ПОЛИТЕХ", 4], ["66937", "ИС(б) - 31", "ПОЛИТЕХ", 4], ["66886", "ИСФ(б) - 31", "ПОЛИТЕХ", 4], ["67023", "ИТД(б) - 31", "ПОЛИТЕХ", 4], ["66924", "ИУС(б) - 31", "ПОЛИТЕХ", 4], ["66895", "КБ(с) - 31", "ПОЛИТЕХ", 4], ["66936", "КСТ(б) - 31", "ПОЛИТЕХ", 4], ["66956", "ЛИ(б) - 31", "ПОЛИТЕХ", 4], ["66921", "ЛТП(б) - 31", "ПОЛИТЕХ", 4], ["66969", "ЛТП(б)з - 31", "ПОЛИТЕХ", 4], ["66918", "МТС(б) - 31", "ПОЛИТЕХ", 4], ["67063", "НТС(с)з - 31", "ПОЛИТЕХ", 4], ["66938", "ОНГ(б) - 31", "ПОЛИТЕХ", 4], ["67024", "ПИА(б) - 31", "ПОЛИТЕХ", 4], ["66885", "ПМ(б) - 31", "ПОЛИТЕХ", 4], ["66919", "ПО(б) - 31", "ПОЛИТЕХ", 4], ["66970", "СДМ(б)з - 31", "ПОЛИТЕХ", 4], ["66994", "СНК(б)з - 31", "ПОЛИТЕХ", 4], ["67115", "ТЛсау(б) - 31", "ПОЛИТЕХ", 4], ["69156", "ТЛсау(б) - 32", "ПОЛИТЕХ", 4], ["69157", "ТЛсау(б) - 33", "ПОЛИТЕХ", 4], ["68080", "ТОИПиэп(б) - 31", "ПОЛИТЕХ", 4], ["68145", "ТОИПиэп(б)з - 31", "ПОЛИТЕХ", 4], ["67050", "ТПН(б) - 31", "ПОЛИТЕХ", 4], ["67116", "ТПН(б)з - 31", "ПОЛИТЕХ", 4], ["66925", "ТХОМ(б) - 31", "ПОЛИТЕХ", 4], ["66923", "ЦМК(б) - 31", "ПОЛИТЕХ", 4], ["67040", "ЭБЗ(б) - 31", "ПОЛИТЕХ", 4], ["66784", "ААХ(б)з - 21", "ПОЛИТЕХ", 5], ["69159", "АС(б)з - 21", "ПОЛИТЕХ", 5], ["66687", "ГД(с) - 21", "ПОЛИТЕХ", 5], ["66760", "ГД(с)з - 21", "ПОЛИТЕХ", 5], ["66782", "ЗЧС(б)з - 21", "ПОЛИТЕХ", 5], ["66662", "КБ(с) - 21", "ПОЛИТЕХ", 5], ["66788", "ЛТП(б)з - 21", "ПОЛИТЕХ", 5], ["66686", "НТС(с) - 21", "ПОЛИТЕХ", 5], ["66790", "ОНГ(б)з - 21", "ПОЛИТЕХ", 5], ["66789", "СДМ(б)з - 21", "ПОЛИТЕХ", 5], ["66809", "СНК(б)з - 21", "ПОЛИТЕХ", 5], ["66864", "ТЛсау(б) - 21", "ПОЛИТЕХ", 5], ["68781", "ТЛсау(б) - 22", "ПОЛИТЕХ", 5], ["68782", "ТЛсау(б) - 23", "ПОЛИТЕХ", 5], ["68146", "ТОИПиэп(б)з - 21", "ПОЛИТЕХ", 5], ["66810", "УЭПС(б)з - 21", "ПОЛИТЕХ", 5], ["65575", "ГД(с) - 11", "ПОЛИТЕХ", 6], ["66561", "ГД(с)з - 11", "ПОЛИТЕХ", 6], ["65574", "КБ(с) - 11", "ПОЛИТЕХ", 6], ["69081", "ПОНБ(с) - 61", "ЮИ", 1], ["69034", "Ю(б) - 61", "ЮИ", 1], ["69035", "Ю(б) - 62", "ЮИ", 1], ["69078", "Ю(б)з - 61", "ЮИ", 1], ["69063", "Ю(м)з - 61", "ЮИ", 1], ["68874", "ГП(м) - 51", "ЮИ", 2], ["68802", "ПОНБ(с) - 51", "ЮИ", 2], ["68801", "Ю(б) - 51", "ЮИ", 2], ["68936", "Ю(б) - 52", "ЮИ", 2], ["68799", "Ю(б)з - 51", "ЮИ", 2], ["68821", "Ю(м)з - 51", "ЮИ", 2], ["68483", "ГП(м)з - 41", "ЮИ", 3], ["68324", "ПОНБ(с) - 41", "ЮИ", 3], ["68325", "ПОНБ(с) - 42", "ЮИ", 3], ["68375", "Ю(б) - 41", "ЮИ", 3], ["68619", "Ю(б) - 42", "ЮИ", 3], ["68432", "Ю(б)з - 41", "ЮИ", 3], ["68454", "Ю(м)з - 41", "ЮИ", 3], ["66897", "ПОНБ(с) - 31", "ЮИ", 4], ["66900", "ПОНБ(с) - 32", "ЮИ", 4], ["66928", "Ю(б) - 31", "ЮИ", 4], ["67046", "Ю(б)з - 31", "ЮИ", 4], ["68105", "Юиэп(б) - 31", "ЮИ", 4], ["68192", "Юиэп(б)оз - 31", "ЮИ", 4], ["66730", "ПОНБ(с) - 21", "ЮИ", 5], ["66731", "ПОНБ(с) - 22", "ЮИ", 5], ["66732", "Ю(б) - 21", "ЮИ", 5], ["68193", "Юиэп(б)оз - 21", "ЮИ", 5]];

const INSTITUTE_FULL_NAMES: Record<string, string> = {
  'ИАСиД': 'Институт архитектуры, строительства и дизайна',
  'ИЛМК': 'Институт лингвистики и межкультурной коммуникации',
  'ИСПТиК': 'Институт социально-политических технологий и коммуникаций',
  'ИЭУ': 'Институт экономики и управления',
  'ОМО': 'Отдел международного образования',
  'ПКВК': 'Отдел кадров высшей квалификации (Аспирантура)',
  'Пединститут': 'Педагогический институт',
  'ПОЛИТЕХ': 'Политехнический институт',
  'ЮИ': 'Юридический институт',
  'ИТ': 'Высшая школа кибернетики и цифровых технологий',
  'ПИ': 'Политехнический институт',
  'ИАиД': 'Институт архитектуры и дизайна',
  'ПедИнститут': 'Педагогический институт',
};

// ============================================================================
// ТИПЫ ДАННЫХ ПРИЛОЖЕНИЯ (TypeScript Interfaces)
// ============================================================================

export type LessonType = 'lecture' | 'practice' | 'lab' | 'seminar' | 'project';
export type WeekParity = 'odd' | 'even';
export type SubgroupFilter = 'all' | '1' | '2';
export type NavTab = 'today' | 'week' | 'calendar' | 'settings';
export type ThemeMode = 'dark' | 'oled' | 'light';
export type AccentColor = 'blue' | 'emerald' | 'violet' | 'amber';

export interface BellSlot {
  pairNumber: number;
  start: string;
  end: string;
  breakAfter?: string;
}

export interface LessonItem {
  id: string;
  slotKey?: string;
  pairNumber: number;
  startTime: string;
  endTime: string;
  subject: string;
  type: LessonType;
  eventTypeShort?: string;
  eventTypeFull?: string;
  room: string;
  roomUrl?: string;
  building: string;
  teacher: string;
  teacherTitle: string;
  teacherUrl?: string;
  subgroup?: 'all' | '1' | '2';
  weekParity: 'both' | WeekParity;
  dayOfWeek: number;
  dateRange?: string;
  dateFrom?: string;
  dateTo?: string;
  isOnline?: boolean;
  department?: string;
  defaultNote?: string;
  overrideStatus?: LessonOverrideStatus;
  overrideReason?: string;
  overrideNewDate?: string;
  overrideNewPairNumber?: number;
  overrideNewStartTime?: string;
  overrideNewRoomCode?: string;
}

export interface StudentGroup {
  id: string;
  code: string;
  name: string;
  specializationCode: string;
  instituteShort: string;
  instituteFull: string;
  course: number;
  degree: 'Бакалавриат' | 'Специалитет' | 'Магистратура' | 'Аспирантура';
  form: 'Очная' | 'Заочная' | 'Очно-заочная';
  studentsCount: number;
  headmanDemo: string;
  hasOfficialSnapshot?: boolean;
  isTestFixture?: boolean;
}

export interface AppSettings {
  selectedGroupId: string;
  subgroup: SubgroupFilter;
  theme: ThemeMode;
  accent: AccentColor;
  compactCards: boolean;
  showWindows: boolean;
  showBigBreak: boolean;
  showPairNumbers: boolean;
  autoWeekParity: boolean;
}

// ============================================================================
// КОНСТАНТЫ И СПРАВОЧНИКИ ТОГУ
// ============================================================================

export const TOGU_BELL_SCHEDULE: BellSlot[] = [
  { pairNumber: 1, start: '08:30', end: '10:00', breakAfter: '10 мин' },
  { pairNumber: 2, start: '10:10', end: '11:40', breakAfter: '10 мин' },
  { pairNumber: 3, start: '11:50', end: '13:20', breakAfter: 'Большой перерыв 30 мин (13:20–13:50)' },
  { pairNumber: 4, start: '13:50', end: '15:20', breakAfter: '10 мин' },
  { pairNumber: 5, start: '15:30', end: '17:00', breakAfter: '10 мин' },
  { pairNumber: 6, start: '17:10', end: '18:40', breakAfter: '10 мин' },
  { pairNumber: 7, start: '18:50', end: '20:20', breakAfter: '10 мин' },
  { pairNumber: 8, start: '20:30', end: '22:00' },
];

export const LESSON_TYPE_META: Record<
  LessonType,
  { label: string; shortLabel: string; badgeDark: string; badgeLight: string; dotColor: string; borderAccent: string }
> = {
  lecture: {
    label: 'Лекция',
    shortLabel: 'Лек',
    badgeDark: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
    badgeLight: 'bg-blue-50 text-blue-700 border-blue-200',
    dotColor: 'bg-blue-400',
    borderAccent: 'border-l-blue-500',
  },
  practice: {
    label: 'Практика',
    shortLabel: 'Пр',
    badgeDark: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    badgeLight: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    dotColor: 'bg-emerald-400',
    borderAccent: 'border-l-emerald-500',
  },
  lab: {
    label: 'Лабораторная',
    shortLabel: 'Лаб',
    badgeDark: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    badgeLight: 'bg-amber-50 text-amber-700 border-amber-200',
    dotColor: 'bg-amber-400',
    borderAccent: 'border-l-amber-500',
  },
  seminar: {
    label: 'Семинар / Зачёт',
    shortLabel: 'Сем',
    badgeDark: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
    badgeLight: 'bg-purple-50 text-purple-700 border-purple-200',
    dotColor: 'bg-purple-400',
    borderAccent: 'border-l-purple-500',
  },
  project: {
    label: 'Проектный практикум',
    shortLabel: 'Проект',
    badgeDark: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    badgeLight: 'bg-cyan-50 text-cyan-700 border-cyan-200',
    dotColor: 'bg-cyan-400',
    borderAccent: 'border-l-cyan-500',
  },
};

export const DAYS_OF_WEEK = [
  { id: 1, short: 'Пн', full: 'Понедельник' },
  { id: 2, short: 'Вт', full: 'Вторник' },
  { id: 3, short: 'Ср', full: 'Среда' },
  { id: 4, short: 'Чт', full: 'Четверг' },
  { id: 5, short: 'Пт', full: 'Пятница' },
  { id: 6, short: 'Сб', full: 'Суббота' },
  { id: 7, short: 'Вс', full: 'Воскресенье' },
];

export const INSTITUTES = [
  { id: 'all', short: 'Все институты', full: 'Все институты и подразделения ТОГУ (753 группы)' },
  { id: 'ИАСиД', short: 'ИАСиД', full: 'Институт архитектуры, строительства и дизайна' },
  { id: 'ПОЛИТЕХ', short: 'ПОЛИТЕХ', full: 'Политехнический институт' },
  { id: 'Пединститут', short: 'Пединститут', full: 'Педагогический институт' },
  { id: 'ИЭУ', short: 'ИЭУ', full: 'Институт экономики и управления' },
  { id: 'ИЛМК', short: 'ИЛМК', full: 'Институт лингвистики и межкультурной коммуникации' },
  { id: 'ИСПТиК', short: 'ИСПТиК', full: 'Институт социально-политических технологий и коммуникаций' },
  { id: 'ЮИ', short: 'ЮИ', full: 'Юридический институт' },
  { id: 'ПКВК', short: 'ПКВК (Асп.)', full: 'Отдел кадров высшей квалификации' },
  { id: 'ОМО', short: 'ОМО', full: 'Отдел международного образования' },
  { id: 'ИТ', short: 'ВШКиЦТ (ИТ)', full: 'Высшая школа кибернетики и цифровых технологий' },
  { id: 'ПИ', short: 'Политех (ПИ)', full: 'Политехнический институт' },
  { id: 'ИАиД', short: 'ИАиД', full: 'Институт архитектуры и дизайна' },
  { id: 'ПедИнститут', short: 'ПедИнститут', full: 'Педагогический институт' },
];

export const OFFICIAL_GROUPS_CATALOG: StudentGroup[] = OFFICIAL_COMPACT_GROUPS.map(([id, code, instShort, course]) => {
  const instFull = INSTITUTE_FULL_NAMES[instShort] || instShort;
  const meta = inferGroupMetadata(id, code, instShort, instFull, course);
  return {
    ...meta,
    studentsCount: 25,
    headmanDemo: `ID группы на togudv.ru: ${id}`,

  };
});

function toMinutes(timeStr: string): number {
  const [h, m] = timeStr.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function getIsoDateString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

function getDayOfWeek1to7(date: Date): number {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}

function getMondayOfWeek(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0);
  const day = getDayOfWeek1to7(d);
  d.setDate(d.getDate() - (day - 1));
  return d;
}

export function getAcademicWeekInfo(date: Date, anchor?: DbGroupSyncMeta): { weekNumber: number; parity: WeekParity } {
  const year = date.getMonth() >= 8 ? date.getFullYear() : date.getFullYear() - 1;
  const sept1 = new Date(year, 8, 1, 12, 0, 0);
  const mondaySept1 = getMondayOfWeek(sept1);
  const targetMonday = getMondayOfWeek(date);
  const diffDays = Math.round((targetMonday.getTime() - mondaySept1.getTime()) / (1000 * 60 * 60 * 24));
  const weekNumber = Math.max(1, Math.floor(diffDays / 7) + 1);
  if (anchor?.sourceKind === 'official_live' && anchor.serverWeekLabel) {
    const parts = new Intl.DateTimeFormat('sv-SE', {timeZone: KHABAROVSK_TIMEZONE})
      .format(new Date(anchor.lastSyncedAtIso));
    const verifiedDay = parseIsoDate(parts);
    const delta = Math.round((targetMonday.getTime() - getMondayOfWeek(verifiedDay).getTime()) / 604800000);
    const same = delta % 2 === 0;
    return {weekNumber, parity: same === (anchor.serverWeekParity === 'odd') ? 'odd' : 'even'};
  }
  const parity: WeekParity = weekNumber % 2 === 1 ? 'odd' : 'even';
  return { weekNumber, parity };
}

const MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'
];

const MONTHS_SHORT = [
  'янв', 'фев', 'мар', 'апр', 'мая', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'
];

function formatHumanDate(date: Date): string {
  const dayInfo = DAYS_OF_WEEK[getDayOfWeek1to7(date) - 1];
  return `${dayInfo.full}, ${date.getDate()} ${MONTHS_GENITIVE[date.getMonth()]}`;
}

function formatDateTimeRu(isoStr: string): string {
  try {
    const d = new Date(isoStr);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${dd}.${mm}.${yyyy}, ${hh}:${min}:${ss}`;
  } catch {
    return isoStr;
  }
}

// ============================================================================
// ГЛАВНЫЙ КОМПОНЕНТ ПРИЛОЖЕНИЯ (App)
// ============================================================================

// ============================================================================
// ЧАСТЬ 4: МОДУЛЬ АВТОМАТИЧЕСКОЙ СИНХРОНИЗАЦИИ (ToguScheduleSyncEngine)
// ============================================================================

export type ScheduleChangeType =
  | 'new_lesson'
  | 'cancelled_lesson'
  | 'rescheduled_time'
  | 'rescheduled_room'
  | 'rescheduled_teacher'
  | 'lesson_type_changed';

export interface DetectedScheduleChange {
  id: string;
  groupId: string;
  groupCode: string;
  changeType: ScheduleChangeType;
  dayOfWeek: number;
  pairNumber: number;
  weekParity: 'both' | OfficialWeekParity;
  subgroup: 'all' | '1' | '2';
  subject: string;
  oldValue?: string;
  newValue?: string;
  description: string;
  severity: 'info' | 'warning' | 'alert';
  detectedAtIso: string;
}

export type SyncErrorKind =
  | 'NETWORK_OFFLINE'
  | 'HTTP_5XX'
  | 'TIMEOUT'
  | 'PARSER_MISMATCH'
  | 'PORTAL_MAINTENANCE'
  | 'RATE_LIMITED'
  | 'UNKNOWN';

export interface SyncErrorRecord {
  id: string;
  groupId: string;
  groupCode: string;
  timestampIso: string;
  timestampKhabarovsk: string;
  errorKind: SyncErrorKind;
  httpStatus?: number;
  message: string;
  userFriendlyHint: string;
  attemptCount: number;
  nextAllowedRetryIso: string;
}

export interface SyncSchedulePolicyConfig {
  daytimeTtlMs: number;
  nighttimeTtlMs: number;
  manualCooldownMs: number;
  requestTimeoutMs: number;
  backoffScheduleMs: number[];
  maxErrorLogs: number;
  maxChangesHistory: number;
}

export const DEFAULT_SYNC_POLICY: SyncSchedulePolicyConfig = {
  daytimeTtlMs: 30 * 60 * 1000,
  nighttimeTtlMs: 4 * 60 * 60 * 1000,
  manualCooldownMs: 10 * 1000,
  requestTimeoutMs: 4500,
  backoffScheduleMs: [30 * 1000, 60 * 1000, 180 * 1000, 600 * 1000],
  maxErrorLogs: 50,
  maxChangesHistory: 50,
};

export interface GroupSyncStatusState {
  groupId: string;
  groupCode: string;
  state: 'idle' | 'checking' | 'up_to_date' | 'changes_applied' | 'stale_offline' | 'error';
  lastSuccessfulSyncIso: string | null;
  lastSuccessfulSyncKhabarovsk: string | null;
  lastCheckedIso: string | null;
  lastCheckedKhabarovsk: string | null;
  isStale: boolean;
  staleWarning: string | null;
  consecutiveErrors: number;
  contentHash: string | null;
  recentChanges: DetectedScheduleChange[];
  errorLogs: SyncErrorRecord[];
  disclaimer: string;
}

export interface SyncResult {
  outcome:
    | 'cache_hit_valid'
    | 'no_changes'
    | 'changes_applied'
    | 'source_unavailable_fallback'
    | 'rate_limited';
  message: string;
  updatedDb: boolean;
  nextDb: SharedScheduleDatabaseState;
  syncLog: DbSyncLogRecord | null;
  changes: DetectedScheduleChange[];
  notificationReport?: NotificationReconcileReport;
  error?: SyncErrorRecord;
  statusState: GroupSyncStatusState;
}

const STORAGE_KEYS = {
  SYNC_STATE_PREFIX: 'togu_sync_state_verified_',
  ERROR_LOGS: 'togu_sync_error_logs_v4',
  CHANGES_HISTORY: 'togu_sync_changes_history_v4',
};

export function isKhabarovskNightHours(nowEpochMs = Date.now()): boolean {
  try {
    const formatter = new Intl.DateTimeFormat('ru-RU', {
      timeZone: KHABAROVSK_TIMEZONE,
      hour: 'numeric',
      hour12: false,
    });
    const hour = Number(formatter.format(new Date(nowEpochMs)));
    return hour >= 23 || hour < 6;
  } catch {
    const khbDate = new Date(nowEpochMs + 10 * 3600 * 1000);
    const hour = khbDate.getUTCHours();
    return hour >= 23 || hour < 6;
  }
}

export function getEffectiveCacheTtlMs(
  nowEpochMs = Date.now(),
  config = DEFAULT_SYNC_POLICY
): number {
  return isKhabarovskNightHours(nowEpochMs) ? config.nighttimeTtlMs : config.daytimeTtlMs;
}

export function evaluateSyncNeed(
  lastCheckedIso: string | null,
  consecutiveErrors = 0,
  nowEpochMs = Date.now(),
  config = DEFAULT_SYNC_POLICY
): { needed: boolean; reason: string; elapsedMinutes: number; nextAllowedCheckEpochMs: number } {
  if (!lastCheckedIso) {
    return {
      needed: true,
      reason: 'Синхронизация ещё ни разу не выполнялась для данной группы',
      elapsedMinutes: 9999,
      nextAllowedCheckEpochMs: nowEpochMs,
    };
  }

  const lastMs = Date.parse(lastCheckedIso);
  if (Number.isNaN(lastMs)) {
    return {
      needed: true,
      reason: 'Некорректная временная метка предыдущей проверки',
      elapsedMinutes: 9999,
      nextAllowedCheckEpochMs: nowEpochMs,
    };
  }

  const elapsedMs = nowEpochMs - lastMs;
  const elapsedMinutes = Math.floor(elapsedMs / 60000);

  if (consecutiveErrors > 0) {
    const backoffIndex = Math.min(consecutiveErrors - 1, config.backoffScheduleMs.length - 1);
    const backoffDelay = config.backoffScheduleMs[backoffIndex];
    if (elapsedMs < backoffDelay) {
      const waitSec = Math.ceil((backoffDelay - elapsedMs) / 1000);
      return {
        needed: false,
        reason: `Защита от перегрузки недоступного сервера ТОГУ (Backoff). Повторная попытка через ${waitSec} сек.`,
        elapsedMinutes,
        nextAllowedCheckEpochMs: lastMs + backoffDelay,
      };
    }
    return {
      needed: true,
      reason: `Истёк интервал задержки после сбоя (${consecutiveErrors} ошибок). Попытка восстановления связи.`,
      elapsedMinutes,
      nextAllowedCheckEpochMs: nowEpochMs,
    };
  }

  const effectiveTtl = getEffectiveCacheTtlMs(nowEpochMs, config);
  if (elapsedMs < effectiveTtl) {
    const remainMins = Math.ceil((effectiveTtl - elapsedMs) / 60000);
    return {
      needed: false,
      reason: `Данные расписания актуальны (проверено ${elapsedMinutes} мин назад, следующий опрос через ${remainMins} мин).`,
      elapsedMinutes,
      nextAllowedCheckEpochMs: lastMs + effectiveTtl,
    };
  }

  return {
    needed: true,
    reason: `Истёк допустимый интервал кэша (${elapsedMinutes} мин >= ${Math.round(effectiveTtl / 60000)} мин). Запланирована фоновая сверка.`,
    elapsedMinutes,
    nextAllowedCheckEpochMs: nowEpochMs,
  };
}

const DAY_NAMES: Record<number, string> = {
  1: 'понедельник',
  2: 'вторник',
  3: 'среду',
  4: 'четверг',
  5: 'пятницу',
  6: 'субботу',
  7: 'воскресенье',
};

export function detectScheduleChanges(
  oldSlots: HydratedScheduleSlot[],
  newSlots: ParsedLessonSlot[],
  groupId: string,
  groupCode: string
): DetectedScheduleChange[] {
  const changes: DetectedScheduleChange[] = [];
  const nowIso = new Date().toISOString();

  const buildSlotMatchKey = (slot: {
    dayOfWeek: number;
    pairNumber: number;
    subgroup: string;
    weekParity: string;
  }) => `${slot.dayOfWeek}__p${slot.pairNumber}__sg${slot.subgroup}__w${slot.weekParity}`;

  const oldMap = new Map<string, HydratedScheduleSlot>();
  for (const s of oldSlots) {
    oldMap.set(buildSlotMatchKey(s), s);
  }

  const newMap = new Map<string, ParsedLessonSlot>();
  for (const s of newSlots) {
    newMap.set(buildSlotMatchKey(s), s);
  }

  for (const [key, nextSlot] of newMap.entries()) {
    const prev = oldMap.get(key);
    const dayName = DAY_NAMES[nextSlot.dayOfWeek] || `день ${nextSlot.dayOfWeek}`;

    if (!prev) {
      changes.push({
        id: `chg_new_${groupId}_${key}_${Date.now()}`,
        groupId,
        groupCode,
        changeType: 'new_lesson',
        dayOfWeek: nextSlot.dayOfWeek,
        pairNumber: nextSlot.pairNumber,
        weekParity: nextSlot.weekParity,
        subgroup: nextSlot.subgroup,
        subject: nextSlot.subject,
        newValue: `${nextSlot.subject} (${nextSlot.eventTypeShort || 'зан.'}, ауд. ${nextSlot.room}, ${nextSlot.teacher})`,
        description: `Новое занятие в ${dayName}: ${nextSlot.pairNumber}-я пара (${nextSlot.startTime}–${nextSlot.endTime}) — «${nextSlot.subject}», ауд. ${nextSlot.room} (${nextSlot.building}), преп. ${nextSlot.teacher}`,
        severity: 'info',
        detectedAtIso: nowIso,
      });
      continue;
    }

    if (prev.startTime !== nextSlot.startTime || prev.endTime !== nextSlot.endTime) {
      const oldValue = prev.startTime + '–' + prev.endTime;
      const newValue = nextSlot.startTime + '–' + nextSlot.endTime;
      changes.push({
        id: 'time_' + key + Date.now(), groupId, groupCode, changeType: 'rescheduled_time',
        dayOfWeek: nextSlot.dayOfWeek, pairNumber: nextSlot.pairNumber,
        weekParity: nextSlot.weekParity, subgroup: nextSlot.subgroup, subject: nextSlot.subject,
        oldValue, newValue, severity: 'warning', detectedAtIso: nowIso,
        description: nextSlot.subject + ' (' + dayName + ') ' + oldValue + ' → ' + newValue,
      });
    }
    if (prev.subject !== nextSlot.subject) {
      changes.push({
        id: `chg_subj_${groupId}_${key}_${Date.now()}`,
        groupId,
        groupCode,
        changeType: 'new_lesson',
        dayOfWeek: nextSlot.dayOfWeek,
        pairNumber: nextSlot.pairNumber,
        weekParity: nextSlot.weekParity,
        subgroup: nextSlot.subgroup,
        subject: nextSlot.subject,
        oldValue: prev.subject,
        newValue: nextSlot.subject,
        description: `Замена предмета в ${dayName} (${nextSlot.pairNumber} пара): вместо «${prev.subject}» назначено «${nextSlot.subject}» (ауд. ${nextSlot.room})`,
        severity: 'alert',
        detectedAtIso: nowIso,
      });
    }

    const prevRoomLabel = prev.isOnline ? 'Дистанционно (ЭИОС)' : `ауд. ${prev.room} (${prev.building})`;
    const nextRoomLabel = nextSlot.isOnline ? 'Дистанционно (ЭИОС)' : `ауд. ${nextSlot.room} (${nextSlot.building})`;
    if (prev.room !== nextSlot.room || prev.isOnline !== nextSlot.isOnline || prev.building !== nextSlot.building) {
      changes.push({
        id: `chg_room_${groupId}_${key}_${Date.now()}`,
        groupId,
        groupCode,
        changeType: 'rescheduled_room',
        dayOfWeek: nextSlot.dayOfWeek,
        pairNumber: nextSlot.pairNumber,
        weekParity: nextSlot.weekParity,
        subgroup: nextSlot.subgroup,
        subject: nextSlot.subject,
        oldValue: prevRoomLabel,
        newValue: nextRoomLabel,
        description: `Перенос аудитории: «${nextSlot.subject}» в ${dayName} (${nextSlot.pairNumber} пара) перенесена из ${prevRoomLabel} в ${nextRoomLabel}`,
        severity: 'warning',
        detectedAtIso: nowIso,
      });
    }

    if (prev.teacher && nextSlot.teacher && prev.teacher !== nextSlot.teacher) {
      changes.push({
        id: `chg_teach_${groupId}_${key}_${Date.now()}`,
        groupId,
        groupCode,
        changeType: 'rescheduled_teacher',
        dayOfWeek: nextSlot.dayOfWeek,
        pairNumber: nextSlot.pairNumber,
        weekParity: nextSlot.weekParity,
        subgroup: nextSlot.subgroup,
        subject: nextSlot.subject,
        oldValue: prev.teacher,
        newValue: nextSlot.teacher,
        description: `Замена преподавателя: «${nextSlot.subject}» в ${dayName} проведёт ${nextSlot.teacher} (ранее: ${prev.teacher})`,
        severity: 'info',
        detectedAtIso: nowIso,
      });
    }

    if (prev.type !== nextSlot.type) {
      changes.push({
        id: `chg_type_${groupId}_${key}_${Date.now()}`,
        groupId,
        groupCode,
        changeType: 'lesson_type_changed',
        dayOfWeek: nextSlot.dayOfWeek,
        pairNumber: nextSlot.pairNumber,
        weekParity: nextSlot.weekParity,
        subgroup: nextSlot.subgroup,
        subject: nextSlot.subject,
        oldValue: prev.type,
        newValue: nextSlot.type,
        description: `Изменён формат занятия: «${nextSlot.subject}» в ${dayName} теперь проводится как ${nextSlot.type} (было: ${prev.type})`,
        severity: 'info',
        detectedAtIso: nowIso,
      });
    }
  }

  for (const [key, oldSlot] of oldMap.entries()) {
    if (!newMap.has(key)) {
      const dayName = DAY_NAMES[oldSlot.dayOfWeek] || `день ${oldSlot.dayOfWeek}`;
      changes.push({
        id: `chg_cancel_${groupId}_${key}_${Date.now()}`,
        groupId,
        groupCode,
        changeType: 'cancelled_lesson',
        dayOfWeek: oldSlot.dayOfWeek,
        pairNumber: oldSlot.pairNumber,
        weekParity: oldSlot.weekParity,
        subgroup: oldSlot.subgroup,
        subject: oldSlot.subject,
        oldValue: `${oldSlot.pairNumber} пара (${oldSlot.startTime}–${oldSlot.endTime}) • ${oldSlot.subject}`,
        newValue: 'Отменено',
        description: `Отмена пары в ${dayName}: ${oldSlot.pairNumber}-я пара «${oldSlot.subject}» (${oldSlot.startTime}–${oldSlot.endTime}, ауд. ${oldSlot.room}) снята с расписания`,
        severity: 'alert',
        detectedAtIso: nowIso,
      });
    }
  }

  return changes;
}

export class ToguScheduleSyncEngine {
  private config: SyncSchedulePolicyConfig;
  private lastManualRefreshTimes = new Map<string, number>();

  constructor(config = DEFAULT_SYNC_POLICY) {
    this.config = config;
  }

  public getPolicy(): SyncSchedulePolicyConfig {
    return { ...this.config };
  }

  public loadGroupSyncStatus(groupId: string, groupCode = 'ТОГУ'): GroupSyncStatusState {
    const raw = localStorage.getItem(`${STORAGE_KEYS.SYNC_STATE_PREFIX}${groupId}`);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.groupId === groupId) {
          return {
            ...parsed,
            errorLogs: this.loadErrorLogs(groupId),
            recentChanges: this.loadChangesHistory(groupId),
          };
        }
      } catch {
        // fallback
      }
    }
    return {
      groupId,
      groupCode,
      state: 'idle',
      lastSuccessfulSyncIso: null,
      lastSuccessfulSyncKhabarovsk: null,
      lastCheckedIso: null,
      lastCheckedKhabarovsk: null,
      isStale: false,
      staleWarning: null,
      consecutiveErrors: 0,
      contentHash: null,
      recentChanges: this.loadChangesHistory(groupId),
      errorLogs: this.loadErrorLogs(groupId),
      disclaimer: 'Синхронизация выполняется по расписанию через портал togudv.ru. В режиме реального времени изменения сайтом вуза не транслируются.',
    };
  }

  public saveGroupSyncStatus(status: GroupSyncStatusState): void {
    try {
      const { errorLogs, recentChanges, ...cleanState } = status;
      localStorage.setItem(`${STORAGE_KEYS.SYNC_STATE_PREFIX}${status.groupId}`, JSON.stringify(cleanState));
    } catch {
      // ignore
    }
  }

  public logSyncError(errorRecord: SyncErrorRecord): void {
    try {
      const allLogs = this.loadErrorLogs();
      const next = [errorRecord, ...allLogs.filter((l) => l.id !== errorRecord.id)].slice(0, this.config.maxErrorLogs);
      localStorage.setItem(STORAGE_KEYS.ERROR_LOGS, JSON.stringify(next));
    } catch {
      // ignore
    }
  }

  public loadErrorLogs(groupId?: string): SyncErrorRecord[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.ERROR_LOGS);
      if (raw) {
        const list: SyncErrorRecord[] = JSON.parse(raw);
        if (Array.isArray(list)) {
          return groupId ? list.filter((l) => l.groupId === groupId) : list;
        }
      }
    } catch {
      // ignore
    }
    return [];
  }

  public clearErrorLogs(groupId?: string): void {
    try {
      if (groupId) {
        const remaining = this.loadErrorLogs().filter((l) => l.groupId !== groupId);
        localStorage.setItem(STORAGE_KEYS.ERROR_LOGS, JSON.stringify(remaining));
      } else {
        localStorage.removeItem(STORAGE_KEYS.ERROR_LOGS);
      }
    } catch {
      // ignore
    }
  }

  public recordScheduleChanges(changes: DetectedScheduleChange[]): void {
    if (changes.length === 0) return;
    try {
      const all = this.loadChangesHistory();
      const next = [...changes, ...all].slice(0, this.config.maxChangesHistory);
      localStorage.setItem(STORAGE_KEYS.CHANGES_HISTORY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }

  public loadChangesHistory(groupId?: string): DetectedScheduleChange[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.CHANGES_HISTORY);
      if (raw) {
        const list: DetectedScheduleChange[] = JSON.parse(raw);
        if (Array.isArray(list)) {
          return groupId ? list.filter((c) => c.groupId === groupId) : list;
        }
      }
    } catch {
      // ignore
    }
    return [];
  }

  public async syncSchedule(params: {
    groupId: string;
    groupCode: string;
    currentDb: SharedScheduleDatabaseState;
    forceManual?: boolean;
    fetchDocumentFn: (groupId: string) => Promise<ParsedScheduleDocument>;
    notificationParams?: {
      targetIsoDate: string;
      targetWeekParity: OfficialWeekParity;
      simulatedMinutesOfDay: number;
      selectedSubgroup: 'all' | '1' | '2';
      notificationsEnabled: boolean;
      leadMinutes: NotificationLeadMinutes;
      lockScreenOngoingEnabled: boolean;
      previousNotifications: ScheduledLessonNotification[];
    };
  }): Promise<SyncResult> {
    const { groupId, groupCode, currentDb, forceManual = false, fetchDocumentFn, notificationParams } = params;
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const nowKhabarovsk = formatKhabarovskDateTime(now);

    let status = this.loadGroupSyncStatus(groupId, groupCode);

    if (forceManual) {
      const lastManual = this.lastManualRefreshTimes.get(groupId) || 0;
      const elapsed = now - lastManual;
      if (elapsed < this.config.manualCooldownMs) {
        const waitSec = Math.ceil((this.config.manualCooldownMs - elapsed) / 1000);
        return {
          outcome: 'rate_limited',
          message: `Защита от нагрузки на сервер ТОГУ: повторный запрос разрешён через ${waitSec} сек.`,
          updatedDb: false,
          nextDb: currentDb,
          syncLog: null,
          changes: [],
          statusState: status,
        };
      }
      this.lastManualRefreshTimes.set(groupId, now);
    }

    if (!forceManual && (!android || status.consecutiveErrors > 0) && (status.consecutiveErrors || currentDb.groupMeta[groupId])) {
      const evaluation = evaluateSyncNeed(status.lastCheckedIso, status.consecutiveErrors, now, this.config);
      if (!evaluation.needed) {
        return {
          outcome: 'cache_hit_valid',
          message: evaluation.reason,
          updatedDb: false,
          nextDb: currentDb,
          syncLog: null,
          changes: [],
          statusState: {
            ...status,
            state: status.isStale ? 'stale_offline' : status.consecutiveErrors ? 'error' : 'up_to_date',
          },
        };
      }
    }

    const prevData = selectGroupScheduleFromDb(currentDb, groupId);
    status = { ...status, state: 'checking' };

    try {
      const freshDoc = await fetchDocumentFn(groupId);

      const comparable = prevData.meta?.sourceKind === 'official_live' && prevData.meta.semester === freshDoc.semester;
      const prevContentHash = comparable ? prevData.meta?.contentHash : null;
      const verified = freshDoc.fetchedAtIso;
      const verifiedLabel = formatKhabarovskDateTime(Date.parse(verified));
      const isHashIdentical = Boolean(prevContentHash && prevContentHash === freshDoc.contentHash);

      const detectedChanges = comparable ? detectScheduleChanges(prevData.lessons, freshDoc.lessons, groupId, groupCode) : [];

      if (isHashIdentical && verified === prevData.meta?.lastSyncedAtIso && detectedChanges.length === 0) {
        const updatedStatus: GroupSyncStatusState = {
          ...status,
          state: 'up_to_date',
          lastSuccessfulSyncIso: verified,
          lastSuccessfulSyncKhabarovsk: verifiedLabel,
          lastCheckedIso: nowIso,
          lastCheckedKhabarovsk: nowKhabarovsk,
          isStale: false,
          staleWarning: null,
          consecutiveErrors: 0,
          contentHash: freshDoc.contentHash,
        };
        this.saveGroupSyncStatus(updatedStatus);

        return {
          outcome: 'no_changes',
          message: `Расписание сверено с источником ТОГУ: изменений нет (хэш совпадает). База данных не перезаписывалась.`,
          updatedDb: false,
          nextDb: currentDb,
          syncLog: null,
          changes: [],
          statusState: updatedStatus,
        };
      }

      const { nextDb, syncLog } = syncGroupScheduleToDatabase(currentDb, freshDoc);
      this.recordScheduleChanges(detectedChanges);

      let notifReport: NotificationReconcileReport | undefined;
      if (notificationParams) {
        const nextGroupData = selectGroupScheduleFromDb(nextDb, groupId);
        notifReport = reconcileScheduleNotifications({
          groupId,
          groupCode,
          lessons: nextGroupData.lessons,
          selectedSubgroup: notificationParams.selectedSubgroup,
          targetIsoDate: notificationParams.targetIsoDate,
          targetWeekParity: notificationParams.targetWeekParity,
          simulatedMinutesOfDay: notificationParams.simulatedMinutesOfDay,
          notificationsEnabled: notificationParams.notificationsEnabled,
          leadMinutes: notificationParams.leadMinutes,
          lockScreenOngoingEnabled: notificationParams.lockScreenOngoingEnabled,
          previousNotifications: notificationParams.previousNotifications,
        });
      }

      const updatedStatus: GroupSyncStatusState = {
        ...status,
        state: 'changes_applied',
        lastSuccessfulSyncIso: verified,
        lastSuccessfulSyncKhabarovsk: verifiedLabel,
        lastCheckedIso: nowIso,
        lastCheckedKhabarovsk: nowKhabarovsk,
        isStale: false,
        staleWarning: null,
        consecutiveErrors: 0,
        contentHash: freshDoc.contentHash,
        recentChanges: detectedChanges,
      };
      this.saveGroupSyncStatus(updatedStatus);

      const changeSummary = detectedChanges.length > 0
        ? `Обнаружено ${detectedChanges.length} изм. (${detectedChanges.map((c) => c.description).join('; ')})`
        : 'Данные обновлены в базе расписания';

      return {
        outcome: 'changes_applied',
        message: `Синхронизация успешна: ${changeSummary}. Уведомления перепланированы.`,
        updatedDb: true,
        nextDb,
        syncLog,
        changes: detectedChanges,
        notificationReport: notifReport,
        statusState: updatedStatus,
      };
    } catch (err) {
      if (err instanceof Error && err.message === 'Группа изменилась') throw err;
      const errorMsg = err instanceof Error ? err.message : String(err);
      const isOffline = !navigator.onLine || errorMsg.includes('Failed to fetch') || errorMsg.includes('NetworkError');
      const is5xx = errorMsg.includes('500') || errorMsg.includes('502') || errorMsg.includes('503') || errorMsg.includes('504');
      const isTimeout = errorMsg.includes('timeout') || errorMsg.includes('AbortError');

      const errorKind: SyncErrorKind = isOffline
        ? 'NETWORK_OFFLINE'
        : is5xx
        ? 'HTTP_5XX'
        : isTimeout
        ? 'TIMEOUT'
        : 'PORTAL_MAINTENANCE';

      const userFriendlyHint = isOffline
        ? 'Отсутствует подключение к сети Интернет на устройстве.'
        : is5xx
        ? 'Сервер расписания ТОГУ (togudv.ru) вернул ошибку или перегружен.'
        : isTimeout
        ? 'Превышено время ожидания ответа от сервера ТОГУ.'
        : 'Сайт ТОГУ временно недоступен или проводятся технические работы.';

      const consecutiveErrors = status.consecutiveErrors + 1;
      const backoffIdx = Math.min(consecutiveErrors - 1, this.config.backoffScheduleMs.length - 1);
      const nextAllowedRetryIso = new Date(now + this.config.backoffScheduleMs[backoffIdx]).toISOString();

      const errorRecord: SyncErrorRecord = {
        id: `err_${groupId}_${now}`,
        groupId,
        groupCode,
        timestampIso: nowIso,
        timestampKhabarovsk: nowKhabarovsk,
        errorKind,
        message: errorMsg,
        userFriendlyHint,
        attemptCount: consecutiveErrors,
        nextAllowedRetryIso,
      };

      this.logSyncError(errorRecord);

      const hasSavedVersion = Boolean(prevData.meta && prevData.lessons.length > 0);
      const staleWarning = hasSavedVersion
        ? `Не удалось сверить расписание. Отображается сохранённая версия от ${formatKhabarovskDateTime(Date.parse(status.lastSuccessfulSyncIso || prevData.meta?.lastSyncedAtIso || nowIso))}. Данные могут быть устаревшими.`
        : `Проверка не удалась, а в локальной базе нет сохранённого расписания для группы ${groupCode}.`;

      const updatedStatus: GroupSyncStatusState = {
        ...status,
        state: hasSavedVersion ? 'stale_offline' : 'error',
        lastCheckedIso: nowIso,
        lastCheckedKhabarovsk: nowKhabarovsk,
        isStale: hasSavedVersion,
        staleWarning,
        consecutiveErrors,
        errorLogs: [errorRecord, ...status.errorLogs].slice(0, this.config.maxErrorLogs),
      };
      this.saveGroupSyncStatus(updatedStatus);

      return {
        outcome: 'source_unavailable_fallback',
        message: staleWarning,
        updatedDb: false,
        nextDb: currentDb,
        syncLog: null,
        changes: [],
        error: errorRecord,
        statusState: updatedStatus,
      };
    }
  }
}

export const defaultToguSyncEngine = new ToguScheduleSyncEngine();

// Точные часы и календарь кампуса ТОГУ (г. Хабаровск, Asia/Vladivostok, UTC+10)
export interface KhabarovskClockState {
  dateObj: Date;
  isoDate: string;
  dayOfWeek: number;
  hours: number;
  minutes: number;
  minutesOfDay: number;
  timeHHMM: string;
}

export function getCurrentKhabarovskClock(nowMs = Date.now()): KhabarovskClockState {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: KHABAROVSK_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(nowMs));
    const map: Record<string, string> = {};
    for (const p of parts) {
      map[p.type] = p.value;
    }
    const y = Number(map.year) || 2026;
    const m = Number(map.month) || 10;
    const d = Number(map.day) || 19;
    let hh = Number(map.hour);
    if (hh === 24) hh = 0;
    const mm = Number(map.minute) || 0;
    const isoDate = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const dateObj = new Date(y, m - 1, d, 12, 0, 0);
    const dayOfWeek = getDayOfWeek1to7(dateObj);
    const minutesOfDay = hh * 60 + mm;
    const timeHHMM = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    return { dateObj, isoDate, dayOfWeek, hours: hh, minutes: mm, minutesOfDay, timeHHMM };
  } catch {
    const khbMs = nowMs + 10 * 3600 * 1000;
    const d = new Date(khbMs);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const hh = d.getUTCHours();
    const mm = d.getUTCMinutes();
    const isoDate = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const dateObj = new Date(y, m - 1, day, 12, 0, 0);
    const dayOfWeek = getDayOfWeek1to7(dateObj);
    const minutesOfDay = hh * 60 + mm;
    const timeHHMM = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    return { dateObj, isoDate, dayOfWeek, hours: hh, minutes: mm, minutesOfDay, timeHHMM };
  }
}
const catalogKey = 'togu_catalog_1';
function cachedCatalog(): { items: StudentGroup[]; at: number } | null {
  try {
    const data = JSON.parse(localStorage.getItem(catalogKey) || 'null');
    return Array.isArray(data?.items) && data.items.length && Number.isFinite(data.at) ? data : null;
  } catch { return null; }
}

const Campus = React.lazy(() => import('./campus/Campus'));

export default function App() {
  const [campus, setCampus] = useState<string | null>(null);
  useEffect(() => {
    if (!android || campus === null) return;
    void NativeApp.toggleBackButtonHandler({ enabled: true }).catch(() => {});
    return () => { void NativeApp.toggleBackButtonHandler({ enabled: false }).catch(() => {}); };
  }, [campus]);
  const openCampus = (room = '') => {
    // One entry for the full-screen map. Capacitor's Back returns to the same date and lesson.
    window.history.pushState({ toguCampus: true }, '');
    setCampus(room);
  };
  const exitCampus = () => {
    if (window.history.state?.toguCampus) window.history.back();
    setCampus(null);
  };
  useEffect(() => {
    const back = () => setCampus(null);
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);

  // Живые часы Хабаровска (обновляются каждые 30 секунд)
  const [khabarovskClock, setKhabarovskClock] = useState<KhabarovskClockState>(() =>
    getCurrentKhabarovskClock(),
  );
  useEffect(() => {
    const timer = setInterval(() => {
      setKhabarovskClock(getCurrentKhabarovskClock());
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  const realToday = khabarovskClock.dateObj;
  const realTodayIso = khabarovskClock.isoDate;
  const realTodayDow = khabarovskClock.dayOfWeek;

  const defaultInitialDateIso = realTodayIso;
  const [activeTab, setActiveTab] = useState<NavTab>('today');

  // 1. ИЗОЛИРОВАННОЕ ХРАНИЛИЩЕ ПОЛЬЗОВАТЕЛЬСКИХ НАСТРОЕК (UserPreferencesStore)
  // Хранится отдельно от базы расписания и сохраняется между посещениями без регистрации
  const [userPrefs, setUserPrefs] = useState<UserPreferencesRecord>(() => loadUserPreferences());

  // Совместимый объект settings и функции обновления
  const settings: AppSettings = useMemo(
    () => ({
      selectedGroupId: userPrefs.primaryGroupId,
      subgroup: userPrefs.subgroup,
      theme: userPrefs.theme,
      accent: userPrefs.accent,
      compactCards: userPrefs.compactCards,
      showWindows: userPrefs.showWindows,
      showBigBreak: userPrefs.showBigBreak,
      showPairNumbers: userPrefs.showPairNumbers,
      autoWeekParity: userPrefs.autoWeekParity,
    }),
    [userPrefs],
  );

  const favoriteGroupIds = userPrefs.favoriteGroupIds;
  const customNotes = userPrefs.personalNotes;

  const updateSettings = (patch: Partial<AppSettings>) => {
    setUserPrefs((prev) => {
      const next: UserPreferencesRecord = {
        ...prev,
        primaryGroupId: patch.selectedGroupId !== undefined ? patch.selectedGroupId : prev.primaryGroupId,
        subgroup: patch.subgroup !== undefined ? patch.subgroup : prev.subgroup,
        theme: patch.theme !== undefined ? patch.theme : prev.theme,
        accent: patch.accent !== undefined ? patch.accent : prev.accent,
        compactCards: patch.compactCards !== undefined ? patch.compactCards : prev.compactCards,
        showWindows: patch.showWindows !== undefined ? patch.showWindows : prev.showWindows,
        showBigBreak: patch.showBigBreak !== undefined ? patch.showBigBreak : prev.showBigBreak,
        showPairNumbers: patch.showPairNumbers !== undefined ? patch.showPairNumbers : prev.showPairNumbers,
        autoWeekParity: patch.autoWeekParity !== undefined ? patch.autoWeekParity : prev.autoWeekParity,
        updatedAtIso: new Date().toISOString(),
      };
      saveUserPreferences(next);
      return next;
    });
  };

  // 2. ЦЕНТРАЛИЗОВАННАЯ РЕЛЯЦИОННАЯ БАЗА РАСПИСАНИЯ (SharedScheduleDatabase)
  // Хранит предметы, преподавателей, аудитории, слоты расписания, сессию и отметки об отмене/переносе
  const [sharedDb, setSharedDb] = useState<SharedScheduleDatabaseState>(() => loadSharedScheduleDatabase());
  const sharedDbRef = useRef<SharedScheduleDatabaseState>(sharedDb);
  useEffect(() => {
    sharedDbRef.current = sharedDb;
  }, [sharedDb]);

  const requestToken = useRef(0);
  const [groupsCatalog, setGroupsCatalog] = useState<StudentGroup[]>(
    () => cachedCatalog()?.items ?? OFFICIAL_GROUPS_CATALOG,
  );
  const [catalogWarning, setCatalogWarning] = useState(() =>
    cachedCatalog() ? '' : 'Загружается каталог ТОГУ. Пока показан встроенный список.',
  );
  const [isLoadingSchedule, setIsLoadingSchedule] = useState<boolean>(true);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  // Состояние автоматической синхронизации расписания с официальным источником ТОГУ (Этап 7)
  const [syncStatus, setSyncStatus] = useState<GroupSyncStatusState>(() =>
    defaultToguSyncEngine.loadGroupSyncStatus(settings.selectedGroupId),
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedDateIso, setSelectedDateIso] = useState<string>(defaultInitialDateIso);
  const previousToday = useRef(realTodayIso);
  useEffect(() => {
    const previous = previousToday.current;
    previousToday.current = realTodayIso;
    setSelectedDateIso((iso) => (iso === previous ? realTodayIso : iso));
  }, [realTodayIso]);
  // Состояния системы локальных уведомлений и карточки экрана блокировки Android (Этап 6)
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem('togu_notif_enabled_v1');
      return v !== null ? JSON.parse(v) : !android;
    } catch {
      return true;
    }
  });
  const [notificationLeadMinutes, setNotificationLeadMinutes] = useState<NotificationLeadMinutes>(() => {
    try {
      const v = localStorage.getItem('togu_notif_lead_v1');
      if (v) {
        const n = Number(JSON.parse(v));
        if (n === 5 || n === 10 || n === 15 || n === 30) return n;
      }
    } catch {}
    return 10;
  });
  const [lockScreenOngoingEnabled, setLockScreenOngoingEnabled] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem('togu_notif_ongoing_v1');
      return v !== null ? JSON.parse(v) : true;
    } catch {
      return true;
    }
  });
  const prevNotifsRef = useRef<ScheduledLessonNotification[]>([]);

  const selectedDateObj = useMemo(() => parseIsoDate(selectedDateIso), [selectedDateIso]);
  const anchor = sharedDb.groupMeta[settings.selectedGroupId];
  const weekFor = (date: Date) => getAcademicWeekInfo(date, anchor);
  const academicInfo = weekFor(selectedDateObj);
  const realTodayAcademicInfo = weekFor(realToday);
  const [weekViewParity, setWeekViewParity] = useState<WeekParity>(academicInfo.parity);
  useEffect(() => {
    if (settings.autoWeekParity) setWeekViewParity(academicInfo.parity);
  }, [academicInfo.parity, settings.autoWeekParity, settings.selectedGroupId]);
  const [weekSelectedDay, setWeekSelectedDay] = useState<number>(realTodayDow);
  const [weekDisplayMode, setWeekDisplayMode] = useState<'single' | 'grid'>('single');
  const [typeFilter, setTypeFilter] = useState<LessonType | 'all'>('all');

  const [groupSearchQuery, setGroupSearchQuery] = useState<string>('');
  const [selectedInstitute, setSelectedInstitute] = useState<string>('all');
  const [selectedCourse, setSelectedCourse] = useState<number | 'all'>('all');

  // Состояния модального окна деталей пары, заметки и управления отменой/переносом в БД
  const [inspectedLesson, setInspectedLesson] = useState<LessonItem | null>(null);
  const [noteDraft, setNoteDraft] = useState<string>('');
  const [overrideStatusDraft, setOverrideStatusDraft] = useState<LessonOverrideStatus>('normal');
  const [overrideReasonDraft, setOverrideReasonDraft] = useState<string>('');
  const [overrideNewRoomDraft, setOverrideNewRoomDraft] = useState<string>('');
  const [overrideNewDateDraft, setOverrideNewDateDraft] = useState<string>('');
  const [overrideNewPairDraft, setOverrideNewPairDraft] = useState<number>(1);

  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
  };

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => setToastMessage(null), 3600);
    return () => clearTimeout(timer);
  }, [toastMessage]);

  const activeGroup = useMemo(
    () =>
      groupsCatalog.find((g) => g.id === settings.selectedGroupId) ||
      OFFICIAL_GROUPS_CATALOG.find((g) => g.id === settings.selectedGroupId) ||
      groupsCatalog.find((g) => g.id === '68805') ||
      groupsCatalog[0],
    [groupsCatalog, settings.selectedGroupId],
  );

  // Выборка (SELECT JOIN) расписания текущей группы из реляционной БД
  const dbGroupData = useMemo(
    () => selectGroupScheduleFromDb(sharedDb, activeGroup.id),
    [sharedDb, activeGroup.id],
  );

  const scheduleMeta = dbGroupData.meta;

  // Загрузка и интеллектуальная синхронизация с официальным источником ТОГУ (Этап 7)
  const loadGroupSchedule = async (groupId: string, forceManual = false) => {
    setIsLoadingSchedule(true);
    setScheduleError(null);

    const token = ++requestToken.current;
    const before = sharedDbRef.current;
    const fetchDocument = async () => {
      const doc = await portal.schedule(activeGroup, forceManual);
      if (token !== requestToken.current || sharedDbRef.current !== before)
        throw new Error('Группа изменилась');
      return doc;
    };

    try {
      const result = await defaultToguSyncEngine.syncSchedule({
        groupId,
        groupCode: activeGroup.code,
        currentDb: sharedDbRef.current,
        forceManual,
        fetchDocumentFn: fetchDocument,
        notificationParams: {
          targetIsoDate: selectedDateIso,
          targetWeekParity: weekViewParity,
          simulatedMinutesOfDay: khabarovskClock.minutesOfDay,
          selectedSubgroup: settings.subgroup,
          notificationsEnabled,
          leadMinutes: notificationLeadMinutes,
          lockScreenOngoingEnabled,
          previousNotifications: prevNotifsRef.current,
        },
      });

      if (token !== requestToken.current) return;
      setSyncStatus(result.statusState);

      if (result.updatedDb) {
        sharedDbRef.current = result.nextDb;
        setSharedDb(result.nextDb);
      }

      if (result.outcome === 'rate_limited') {
        showToast(result.message);
      } else if (result.outcome === 'cache_hit_valid') {
        if (forceManual) showToast(result.message);
        if (result.statusState.staleWarning && !result.statusState.isStale)
          setScheduleError(result.statusState.staleWarning);
      } else if (result.outcome === 'no_changes') {
        if (forceManual) showToast('В доступной версии изменений нет');
      } else if (result.outcome === 'changes_applied' && result.changes.length) {
        showToast(`Синхронизация: обнаружено ${result.changes.length} изм.`);
      } else if (result.outcome === 'source_unavailable_fallback') {
        setScheduleError(result.statusState.isStale ? null : result.message);
      }
    } catch (err) {
      if (token !== requestToken.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setScheduleError(msg);
    } finally {
      if (token === requestToken.current) setIsLoadingSchedule(false);
    }
  };

  useEffect(() => {
    let mounted = true;
    const refresh = async () => {
      if (document.hidden) return;
      const saved = cachedCatalog();
      if (saved && Date.now() - saved.at < 12 * 3600000) return;
      try {
        const { groups, at } = await portal.catalog();
        if (!mounted) return;
        const items = groups.map((g) => ({ ...g, studentsCount: 0, headmanDemo: '' }));
        localStorage.setItem(catalogKey, JSON.stringify({ items, at }));
        setGroupsCatalog(items);
        setCatalogWarning('');
      } catch {
        if (mounted)
          setCatalogWarning(
            saved
              ? 'Каталог не обновлён. Показана сохранённая копия.'
              : 'Список групп встроенный. Нет связи с каталогом ТОГУ.',
          );
      }
    };
    void refresh();
    const timer = setInterval(refresh, 3600000);
    window.addEventListener('online', refresh);
    return () => {
      mounted = false;
      clearInterval(timer);
      window.removeEventListener('online', refresh);
    };
  }, []);

  useEffect(() => {
    void watchGroup(activeGroup, notificationsEnabled).catch(() =>
      showToast('Не удалось включить фоновую проверку'),
    );
  }, [activeGroup.id, activeGroup.code, notificationsEnabled]);

  useEffect(() => {
    setSyncStatus(defaultToguSyncEngine.loadGroupSyncStatus(activeGroup.id, activeGroup.code));
    const refresh = () => {
      if (!document.hidden) void loadGroupSchedule(activeGroup.id);
    };
    refresh();
    const timer = setInterval(refresh, 5 * 60000);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      ++requestToken.current;
      clearInterval(timer);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [activeGroup.id, activeGroup.code]);

  // Обработка импорта .html файла в централизованную реляционную БД
  const handleHtmlFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const htmlContent = String(reader.result || '');
        if (htmlContent.includes('rasp-group-list') && htmlContent.includes('inst_name')) {
          const parsedGroups = parseOfficialGroupsHtml(htmlContent);
          setCatalogWarning('Каталог импортирован вручную.');
          setGroupsCatalog(
            parsedGroups.map((g) => ({
              ...g,
              studentsCount: 25,
              headmanDemo: `ID группы на togudv.ru: ${g.id}`,
            })),
          );
          showToast(`В каталог загружено ${parsedGroups.length} групп ТОГУ!`);
        } else {
          const parsedDoc = parseOfficialScheduleHtml(htmlContent, activeGroup.id, 'user_imported_html');
          if (
            parsedDoc.groupId !== activeGroup.id ||
            !parsedDoc.lessons.length ||
            parsedDoc.groupCode.replace(/\s/g, '') !== activeGroup.code.replace(/\s/g, '')
          ) {
            throw new Error('Проверьте выбранную группу и содержимое файла');
          }
          ++requestToken.current;
          setIsLoadingSchedule(false);
          const { nextDb, syncLog } = syncGroupScheduleToDatabase(sharedDbRef.current, parsedDoc);
          setSharedDb(nextDb);
          setScheduleError(null);
          updateSettings({ selectedGroupId: parsedDoc.groupId });
          showToast('Расписание импортировано');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setScheduleError('Не удалось импортировать файл');
        showToast('Ошибка: выбранный файл не соответствует структуре расписания ТОГУ');
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const toggleFavoriteGroup = (groupId: string) => {
    setUserPrefs((prev) => {
      const exists = prev.favoriteGroupIds.includes(groupId);
      const nextFavs = exists
        ? prev.favoriteGroupIds.filter((id) => id !== groupId)
        : [...prev.favoriteGroupIds, groupId];
      const next: UserPreferencesRecord = {
        ...prev,
        favoriteGroupIds: nextFavs,
        updatedAtIso: new Date().toISOString(),
      };
      saveUserPreferences(next);
      const grp = groupsCatalog.find((g) => g.id === groupId);
      if (grp) {
        showToast(
          exists ? `Группа ${grp.code} удалена из избранного` : `Группа ${grp.code} сохранена в избранное`,
        );
      }
      return next;
    });
  };

  const saveLessonNoteAndOverride = (lesson: LessonItem) => {
    // 1. Сохраняем личную заметку в изолированное хранилище UserPreferencesStore
    setUserPrefs((prev) => {
      const nextNotes = { ...prev.personalNotes };
      if (!noteDraft.trim()) {
        delete nextNotes[lesson.id];
      } else {
        nextNotes[lesson.id] = noteDraft.trim();
      }
      const next: UserPreferencesRecord = {
        ...prev,
        personalNotes: nextNotes,
        updatedAtIso: new Date().toISOString(),
      };
      saveUserPreferences(next);
      return next;
    });

    // 2. Сохраняем отметку об отмене / переносе в таблицу schedule_overrides централизованной БД
    if (lesson.slotKey) {
      const pairSlot = TOGU_BELL_SCHEDULE.find((b) => b.pairNumber === overrideNewPairDraft);
      const nextDb = upsertScheduleOverrideInDb(sharedDbRef.current, {
        slotKey: lesson.slotKey,
        groupId: activeGroup.id,
        status: overrideStatusDraft,
        reason: overrideReasonDraft.trim(),
        newRoomCode:
          overrideStatusDraft === 'rescheduled' ? overrideNewRoomDraft.trim() || lesson.room : undefined,
        newDate: overrideStatusDraft === 'rescheduled' ? overrideNewDateDraft.trim() : undefined,
        newPairNumber: overrideStatusDraft === 'rescheduled' ? overrideNewPairDraft : undefined,
        newStartTime: overrideStatusDraft === 'rescheduled' && pairSlot ? pairSlot.start : undefined,
        updatedAtIso: new Date().toISOString(),
      });
      setSharedDb(nextDb);
    }

    showToast('Изменения сохранены');
  };

  const groupLessons: LessonItem[] = dbGroupData.lessons;

  useEffect(() => {
    if (!android) return;
    const verified = scheduleMeta?.sourceKind === 'official_live' &&
      scheduleMeta.groupId === activeGroup.id && scheduleMeta.groupCode.replace(/\s/g, '').toLowerCase() === activeGroup.code.replace(/\s/g, '').toLowerCase();
    void updateLive({
      id: activeGroup.id, code: activeGroup.code,
      at: verified ? Date.parse(scheduleMeta.lastSyncedAtIso) : 0,
      stale: syncStatus.isStale || Boolean(scheduleError),
      slots: verified ? liveSlots(realTodayIso, groupLessons, settings.subgroup, scheduleMeta) : [],
    }).catch(() => showToast('Не удалось обновить виджет'));
  }, [activeGroup.id, activeGroup.code, scheduleMeta, groupLessons, settings.subgroup, realTodayIso,
      syncStatus.isStale, scheduleError]);
  const calendarEvents: ParsedCalendarEvent[] = useMemo(() => {
    return scheduleMeta ? dbGroupData.calendarEvents : [];
  }, [scheduleMeta, dbGroupData.calendarEvents]);

  const currentMinutes = khabarovskClock.minutesOfDay;
  const notificationReport = useMemo(() => {
    const report = reconcileScheduleNotifications({
      groupId: activeGroup.id,
      groupCode: activeGroup.code,
      lessons: dbGroupData.lessons,
      selectedSubgroup: settings.subgroup,
      targetIsoDate: selectedDateIso,
      targetWeekParity: academicInfo.parity,
      simulatedMinutesOfDay: currentMinutes,
      notificationsEnabled,
      leadMinutes: notificationLeadMinutes,
      lockScreenOngoingEnabled,
      previousNotifications: prevNotifsRef.current,
    });
    prevNotifsRef.current = report.activeNotifications;
    return report;
  }, [
    activeGroup.id,
    activeGroup.code,
    dbGroupData.lessons,
    settings.subgroup,
    selectedDateIso,
    academicInfo.parity,
    currentMinutes,
    notificationsEnabled,
    notificationLeadMinutes,
    lockScreenOngoingEnabled,
  ]);

  const updateNotificationLead = (mins: NotificationLeadMinutes) => {
    setNotificationLeadMinutes(mins);
    try {
      localStorage.setItem('togu_notif_lead_v1', JSON.stringify(mins));
    } catch {}
    showToast(`Интервал уведомлений изменён: за ${mins} минут до начала пары (ХБР, UTC+10)`);
  };

  const toggleNotificationsMaster = async (nextVal: boolean) => {
    if (android && nextVal) {
      try {
        if ((await LocalNotifications.requestPermissions()).display !== 'granted') {
          showToast('Разрешите уведомления в настройках Android');
          return;
        }
      } catch {
        showToast('Не удалось запросить разрешение');
        return;
      }
    }
    setNotificationsEnabled(nextVal);
    try {
      localStorage.setItem('togu_notif_enabled_v1', JSON.stringify(nextVal));
    } catch {}
    showToast(nextVal ? `Уведомления об обновлении расписания включены` : 'Уведомления отключены');
  };

  const weekDaysStrip = useMemo(() => {
    const monday = getMondayOfWeek(selectedDateObj);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const iso = getIsoDateString(d);
      const dow = i + 1;
      const dayMeta = DAYS_OF_WEEK[i];
      const { parity } = weekFor(d);
      const count = groupLessons.filter(
        (l) =>
          l.dayOfWeek === dow &&
          (!l.dateFrom || iso >= l.dateFrom) &&
          (!l.dateTo || iso <= l.dateTo) &&
          (l.weekParity === 'both' || l.weekParity === parity) &&
          (settings.subgroup === 'all' || l.subgroup === 'all' || l.subgroup === settings.subgroup),
      ).length;

      return {
        date: d,
        iso,
        dayNumber: d.getDate(),
        monthShort: MONTHS_SHORT[d.getMonth()],
        shortName: dayMeta.short,
        fullName: dayMeta.full,
        isToday: iso === realTodayIso,
        isSelected: iso === selectedDateIso,
        lessonsCount: count,
      };
    });
  }, [selectedDateObj, groupLessons, realTodayIso, selectedDateIso, settings.subgroup]);

  const lessonsForSelectedDate = useMemo(() => {
    const dow = getDayOfWeek1to7(selectedDateObj);
    const { parity } = academicInfo;
    return groupLessons
      .filter((l) => {
        if (
          l.dayOfWeek !== dow ||
          (l.dateFrom && selectedDateIso < l.dateFrom) ||
          (l.dateTo && selectedDateIso > l.dateTo)
        )
          return false;
        if (l.weekParity !== 'both' && l.weekParity !== parity) return false;
        if (settings.subgroup !== 'all' && l.subgroup !== 'all' && l.subgroup !== settings.subgroup)
          return false;
        if (typeFilter !== 'all' && l.type !== typeFilter) return false;
        return true;
      })
      .sort((a, b) => a.pairNumber - b.pairNumber);
  }, [groupLessons, selectedDateObj, settings.subgroup, typeFilter]);

  const getLessonsForWeekday = (dayOfWeek: number, parity: WeekParity) => {
    const day = getMondayOfWeek(selectedDateObj);
    day.setDate(day.getDate() + dayOfWeek - 1 + (parity === academicInfo.parity ? 0 : 7));
    const iso = getIsoDateString(day);
    return groupLessons
      .filter((l) => {
        if (l.dayOfWeek !== dayOfWeek || (l.dateFrom && iso < l.dateFrom) || (l.dateTo && iso > l.dateTo))
          return false;
        if (l.weekParity !== 'both' && l.weekParity !== parity) return false;
        if (settings.subgroup !== 'all' && l.subgroup !== 'all' && l.subgroup !== settings.subgroup)
          return false;
        if (typeFilter !== 'all' && l.type !== typeFilter) return false;
        return true;
      })
      .sort((a, b) => a.pairNumber - b.pairNumber);
  };

  const shiftSelectedDate = (daysDelta: number) => {
    const d = new Date(selectedDateObj);
    d.setDate(d.getDate() + daysDelta);
    setSelectedDateIso(getIsoDateString(d));
  };

  const filteredGroups = useMemo(() => {
    const qRaw = groupSearchQuery.trim().toLowerCase();
    const qNormalized = qRaw.replace(/\s*-\s*/g, '-');

    const allFiltered = groupsCatalog.filter((g) => {
      if (selectedInstitute !== 'all') {
        if (selectedInstitute === 'ПИ' && g.instituteShort !== 'ПОЛИТЕХ' && g.instituteShort !== 'ПИ')
          return false;
        else if (selectedInstitute === 'ИАиД' && g.instituteShort !== 'ИАСиД' && g.instituteShort !== 'ИАиД')
          return false;
        else if (
          selectedInstitute === 'ПедИнститут' &&
          g.instituteShort !== 'Пединститут' &&
          g.instituteShort !== 'ПедИнститут'
        )
          return false;
        else if (
          selectedInstitute !== 'ПИ' &&
          selectedInstitute !== 'ИАиД' &&
          selectedInstitute !== 'ПедИнститут' &&
          g.instituteShort !== selectedInstitute
        ) {
          return false;
        }
      }
      if (selectedCourse !== 'all' && g.course !== selectedCourse) return false;
      if (!qRaw) return true;
      const codeNorm = g.code.toLowerCase().replace(/\s*-\s*/g, '-');
      return (
        g.code.toLowerCase().includes(qRaw) ||
        codeNorm.includes(qNormalized) ||
        g.id.toLowerCase().includes(qRaw) ||
        g.name.toLowerCase().includes(qRaw) ||
        g.specializationCode.toLowerCase().includes(qRaw) ||
        g.instituteShort.toLowerCase().includes(qRaw) ||
        g.instituteFull.toLowerCase().includes(qRaw)
      );
    });

    return allFiltered.sort((a, b) => {
      const aPriority = Number(favoriteGroupIds.includes(a.id));
      const bPriority = Number(favoriteGroupIds.includes(b.id));
      return bPriority - aPriority;
    });
  }, [groupsCatalog, groupSearchQuery, selectedInstitute, selectedCourse, favoriteGroupIds]);

  const handleInspectLesson = (lesson: LessonItem) => {
    setInspectedLesson(lesson);
    setNoteDraft(customNotes[lesson.id] ?? lesson.defaultNote ?? '');
    setOverrideStatusDraft(lesson.overrideStatus || 'normal');
    setOverrideReasonDraft(lesson.overrideReason || '');
    setOverrideNewRoomDraft(lesson.overrideNewRoomCode || lesson.room || '');
    setOverrideNewDateDraft(lesson.overrideNewDate || '');
    setOverrideNewPairDraft(lesson.overrideNewPairNumber || lesson.pairNumber || 1);
  };

  const [panel, setPanel] = useState<'groups' | 'filters' | 'sync' | null>(null);
  const [limit, setLimit] = useState(40);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [month, setMonth] = useState(() => new Date(realToday.getFullYear(), realToday.getMonth(), 1, 12));
  const groups = favoritesOnly
    ? filteredGroups.filter((g) => favoriteGroupIds.includes(g.id))
    : filteredGroups;
  const tabs = [
    { id: 'today', name: 'Сегодня', icon: CalendarCheck },
    { id: 'week', name: 'Неделя', icon: Layers },
    { id: 'calendar', name: 'Календарь', icon: CalendarDays },
    { id: 'campus', name: 'Карта', icon: MapIcon },
    { id: 'settings', name: 'Настройки', icon: Settings },
  ] as const;
  const todayPage = activeTab === 'today';
  const dateTitle = (d: Date) => d.getDate() + ' ' + MONTHS_GENITIVE[d.getMonth()];
  const weekday = (d: Date) => DAYS_OF_WEEK[getDayOfWeek1to7(d) - 1].full;
  const parityLabel = (p: WeekParity) => (p === 'odd' ? 'Числитель' : 'Знаменатель');
  const filtersOn = typeFilter !== 'all' || settings.subgroup !== 'all';
  const close = () => {
    setPanel(null);
    setInspectedLesson(null);
  };
  const dialog = useRef<HTMLDialogElement>(null);
  const modal = Boolean(panel || inspectedLesson);
  useEffect(() => {
    if (!modal) return;
    const el = dialog.current!;
    el.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      el.close();
      document.body.style.overflow = '';
    };
  }, [modal]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [activeTab, selectedDateIso]);
  const go = (tab: NavTab) => {
    if (tab === 'today') setSelectedDateIso(realTodayIso);
    if (tab === 'week') setWeekSelectedDay(getDayOfWeek1to7(selectedDateObj));
    if (tab === 'calendar')
      setMonth(new Date(selectedDateObj.getFullYear(), selectedDateObj.getMonth(), 1, 12));
    setActiveTab(tab);
  };
  const step = (amount: number) => {
    if (activeTab === 'week') {
      const d = weekDate(weekSelectedDay);
      d.setDate(d.getDate() + amount);
      setSelectedDateIso(getIsoDateString(d));
      setWeekSelectedDay(getDayOfWeek1to7(d));
      setWeekViewParity(weekFor(d).parity);
    } else shiftSelectedDate(amount);
  };
  const weekStart = getMondayOfWeek(selectedDateObj);
  if (weekViewParity !== academicInfo.parity) weekStart.setDate(weekStart.getDate() + 7);
  const weekDate = (n: number) => {
    const d = new Date(weekStart);
    d.setDate(d.getDate() + n - 1);
    return d;
  };
  const days =
    activeTab === 'week'
      ? DAYS_OF_WEEK.map((d) => ({
          ...d,
          iso: getIsoDateString(weekDate(d.id)),
          shortName: d.short,
          dayNumber: weekDate(d.id).getDate(),
          isSelected: weekSelectedDay === d.id,
          lessonsCount: getLessonsForWeekday(d.id, weekViewParity).length,
        }))
      : weekDaysStrip;
  const swipeEnabled = todayPage || (activeTab === 'week' && weekDisplayMode === 'single');
  const { preview, handlers } = useDaySwipe(swipeEnabled && !modal, step);
  const highlightedDay = preview ?? days.findIndex(day => day.isSelected);
  const strip = (
    <div className="strip" style={{ '--selected-day': highlightedDay } as React.CSSProperties}>
      {days.map((day, i) => (
        <button
          key={day.iso}
          aria-pressed={day.isSelected}
          data-highlight={highlightedDay === i}
          aria-label={day.shortName + ', ' + dateTitle(parseIsoDate(day.iso))}
          onClick={() => (activeTab === 'week' ? setWeekSelectedDay(i + 1) : setSelectedDateIso(day.iso))}
        >
          <span>{day.shortName}</span>
          <b>{day.dayNumber}</b>
          <i className={day.lessonsCount ? 'dot' : ''} />
        </button>
      ))}
    </div>
  );
  const filters = (
    <>
      <h3>Подгруппа</h3>
      <div className="segments">
        {(['all', '1', '2'] as const).map((s) => (
          <button
            key={s}
            aria-pressed={settings.subgroup === s}
            onClick={() => updateSettings({ subgroup: s })}
          >
            {s === 'all' ? 'Все' : s + '-я'}
          </button>
        ))}
      </div>
      <h3>Тип занятия</h3>
      <div className="block">
        {(['all', ...Object.keys(LESSON_TYPE_META)] as (LessonType | 'all')[]).map((t) => (
          <button className="row" key={t} onClick={() => setTypeFilter(t)}>
            {t === 'all' ? 'Все занятия' : LESSON_TYPE_META[t].label}
            {typeFilter === t && <Check />}
          </button>
        ))}
      </div>
    </>
  );
  const list = (items: LessonItem[], iso: string) => {
    const phases = items.map((l) => lessonPhase(l, iso, realTodayIso, currentMinutes));
    const current = items.filter((_, i) => phases[i] === 'now');
    const next = items.findIndex(
      (l, i) =>
        phases[i] === 'next' &&
        l.overrideStatus !== 'cancelled' &&
        (!l.overrideNewDate || l.overrideNewDate === iso),
    );
    const pending = items.filter((_, i) => phases[i] === 'next');
    const earlier = items.filter((_, i) => phases[i] === 'past');
    const render = (l: LessonItem, hero = false) => {
      const moved = l.overrideStatus === 'rescheduled';
      const cancelled = l.overrideStatus === 'cancelled';
      const start = l.overrideNewStartTime || l.startTime;
      const end = endOf(l);
      const left = toMinutes(end) - currentMinutes;
      const info = [
        l.eventTypeFull || LESSON_TYPE_META[l.type].label,
        l.subgroup && l.subgroup !== 'all' ? l.subgroup + ' подгр.' : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const room = l.isOnline ? 'Онлайн' : l.overrideNewRoomCode || l.room;
      const destination = lessonDestination(l);
      const location = destination ? (
        <button className="campusRoom" aria-label={'На карте · ' + room} onClick={() => openCampus(destination)}>
          <MapPin />{room}
        </button>
      ) : <span><MapPin />{room}</span>;
      const idx = items.indexOf(l);
      const label = cancelled ? 'Отменено' : moved ? 'Перенос ' + (l.overrideNewDate || '') : '';
      const note = customNotes[l.id];
      const gap = idx > 0 && phases[idx - 1] === 'next' && l.pairNumber - items[idx - 1].pairNumber > 1;
      return (
        <React.Fragment key={l.id}>
          {settings.showWindows && gap && (
            <small className="gap">
              Окно · {items[idx - 1].endTime} — {start}
            </small>
          )}
          {settings.showBigBreak &&
            l.pairNumber === 4 &&
            idx > 0 &&
            items[idx - 1].pairNumber === 3 &&
            phases[idx - 1] === 'next' && <small className="gap">Большая перемена · 30 мин</small>}
          <div className={hero ? 'hero' : 'lesson'}>
            <button className="inspectLesson" aria-label={l.subject + ' · ' + start + ' · ' + room} onClick={() => handleInspectLesson(l)} />
            {hero ? (
              <>
                <div className="between">
                  <span className="now">
                    <i />
                    Сейчас
                  </span>
                  <span className="left">Осталось {left} мин</span>
                </div>
                <h2>{l.subject}</h2>
                <div className="facts">
                  {location}
                  <span>{info}</span>
                </div>
                {l.teacher && (
                  <div className="teacher">
                    <User />
                    {l.teacher}
                  </div>
                )}
                <div className="progress">
                  <div
                    style={{ width: 100 * (1 - left / Math.max(1, toMinutes(end) - toMinutes(start))) + '%' }}
                  />
                </div>
                <div className="between times">
                  <b>{start}</b>
                  {settings.showPairNumbers && <small>{l.pairNumber} пара</small>}
                  <b>{end}</b>
                </div>
              </>
            ) : (
              <>
                <div className="slot">
                  <b>{start}</b>
                  <small>{end}</small>
                  {settings.showPairNumbers && <small>{l.pairNumber} пара</small>}
                </div>
                <div className="summary">
                  {label && <small>{label}</small>}
                  <strong className={cancelled ? 'cancelled' : ''}>{l.subject}</strong>
                  <div className="facts">
                    {location}
                    <span>{info}</span>
                  </div>
                  {!settings.compactCards && l.teacher && <small>{l.teacher}</small>}
                </div>
                <ChevronRight />
              </>
            )}
            {note && (
              <span className="note">
                <FileText />
                {note}
              </span>
            )}
          </div>
        </React.Fragment>
      );
    };
    if (!items.length)
      return (
        <div className="empty">
          <Calendar />
          {filtersOn ? 'Нет занятий по фильтру' : 'Занятий нет'}
          {filtersOn && (
            <button
              onClick={() => {
                setTypeFilter('all');
                updateSettings({ subgroup: 'all' });
              }}
            >
              Сбросить фильтры
            </button>
          )}
        </div>
      );
    return (
      <>
        {current.map((l) => render(l, true))}
        {pending.length > 0 && (
          <>
            <h3 className="between">
              {iso === realTodayIso && (current.length || earlier.length) ? 'Далее' : 'Расписание'}
              {iso === realTodayIso &&
                !current.length &&
                next >= 0 &&
                items[next].overrideStatus !== 'cancelled' && (
                  <small>
                    Через{' '}
                    {toMinutes(items[next].overrideNewStartTime || items[next].startTime) - currentMinutes}{' '}
                    мин
                  </small>
                )}
            </h3>
            <div className="stack">{pending.map((l) => render(l))}</div>
          </>
        )}
        {earlier.length > 0 && (
          <>
            <h3>Прошедшие</h3>
            <div className="stack past">{earlier.map((l) => render(l))}</div>
          </>
        )}
      </>
    );
  };
  const groupButton = (
    <button
      className="group"
      aria-label={'Выбрать группу, сейчас ' + activeGroup.code}
      onClick={() => setPanel('groups')}
    >
      <GraduationCap />
      <strong>{activeGroup.code}</strong>
      <ChevronDown />
    </button>
  );
  const nav = (
    <nav aria-label="Основная навигация">
      {tabs.map(({ id, name, icon: Icon }) => (
        <button
          key={id}
          aria-current={activeTab === id ? 'page' : undefined}
          onClick={() => id === 'campus' ? openCampus() : go(id)}
        >
          <Icon />
          {name}
        </button>
      ))}
    </nav>
  );
  const arrows = (move: (v: number) => void) => (
    <div className="arrows">
      <button aria-label="Назад" onClick={() => move(-1)}>
        <ChevronLeft />
      </button>
      <button aria-label="Вперёд" onClick={() => move(1)}>
        <ChevronRight />
      </button>
    </div>
  );
  const syncTime = scheduleMeta
    ? formatKhabarovskDateTime(Date.parse(scheduleMeta.lastSyncedAtIso))
    : 'Нет данных';
  const ready = Boolean(scheduleMeta);
  const busy = isLoadingSchedule && !ready;
  const calendarStart = getDayOfWeek1to7(month) - 1;
  const calendarLength = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const goGroup = (id: string) => {
    updateSettings({ selectedGroupId: id });
    setGroupSearchQuery('');
    setSelectedCourse('all');
    setSelectedInstitute('all');
    setFavoritesOnly(false);
    close();
    go('today');
  };
  const settingsRows = [
    ['compactCards', 'Компактные карточки'],
    ['showPairNumbers', 'Номера пар'],
    ['showWindows', 'Окна между парами'],
    ['showBigBreak', 'Большая перемена'],
    ['autoWeekParity', 'Автовыбор недели'],
  ] as const;
  return (
    <div className={'shell ' + settings.theme + (settings.compactCards ? ' compact' : '')}>
      <aside>
        <div className="brand">
          <GraduationCap />
          ТОГУ
        </div>
        {nav}
      </aside>
      <main>
        <header className="between">
          {groupButton}
          {activeTab !== 'settings' && (
            <button className="round" aria-label="Фильтры" onClick={() => setPanel('filters')}>
              <SlidersHorizontal />
              {filtersOn && <i />}
            </button>
          )}
        </header>
        <section key={activeTab} className={swipeEnabled ? 'day-swipe' : undefined} {...handlers}>
          {(todayPage || activeTab === 'week') && (
            <>
              <div className="between heading">
                <div>
                  <h1>{todayPage ? weekday(selectedDateObj) : 'Неделя'}</h1>
                  <p>
                    {todayPage
                      ? dateTitle(selectedDateObj) + ' · ' + academicInfo.weekNumber + ' неделя'
                      : dateTitle(weekStart) + ' — ' + dateTitle(weekDate(7))}{' '}
                    · {parityLabel(todayPage ? academicInfo.parity : weekViewParity)}
                  </p>
                </div>
                {arrows((v) => step(todayPage ? v : v * 7))}
              </div>
              {todayPage ? (
                strip
              ) : (
                <>
                  <div className="segments">
                    {(['odd', 'even'] as const).map((p) => (
                      <button
                        key={p}
                        aria-pressed={weekViewParity === p}
                        onClick={() => setWeekViewParity(p)}
                      >
                        {parityLabel(p)}
                      </button>
                    ))}
                    <button
                      aria-label="Вид недели"
                      onClick={() => setWeekDisplayMode(weekDisplayMode === 'grid' ? 'single' : 'grid')}
                    >
                      {weekDisplayMode === 'grid' ? <CalendarDays /> : <List />}
                    </button>
                  </div>
                  {weekDisplayMode === 'single' && strip}
                </>
              )}
            </>
          )}
          {activeTab === 'calendar' && (
            <>
              <div className="between heading">
                <div>
                  <h1>Календарь</h1>
                  <p className="month">
                    {month.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })}
                  </p>
                </div>
                {arrows((v) => setMonth(new Date(month.getFullYear(), month.getMonth() + v, 1, 12)))}
              </div>
              <div className="monthGrid">
                {DAYS_OF_WEEK.map((d) => (
                  <small key={d.id}>{d.short}</small>
                ))}
                {Array.from({ length: calendarLength }, (_, i) => {
                  const d = new Date(month.getFullYear(), month.getMonth(), i + 1, 12);
                  const iso = getIsoDateString(d);
                  return (
                    <button
                      key={iso}
                      style={i === 0 ? { gridColumnStart: calendarStart + 1 } : undefined}
                      aria-current={iso === realTodayIso ? 'date' : undefined}
                      aria-pressed={iso === selectedDateIso}
                      onClick={() => {
                        setSelectedDateIso(iso);
                        setActiveTab('today');
                      }}
                    >
                      {i + 1}
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {activeTab !== 'settings' && (
            <>
              {busy ? (
                <div className="empty">
                  <RefreshCw className="spin" />
                  Загружаем расписание…
                </div>
              ) : (
                (syncStatus.isStale || !ready || scheduleError) && (
                  <div className="warning">
                    <AlertCircle />
                    <span>
                      {ready ? 'Сохранённая копия · ' + syncTime : 'Не удалось загрузить расписание'}
                    </span>
                    <button onClick={() => loadGroupSchedule(activeGroup.id, true)}>Повторить</button>
                  </div>
                )
              )}
              {ready && todayPage && list(lessonsForSelectedDate, selectedDateIso)}
              {ready &&
                activeTab === 'week' &&
                DAYS_OF_WEEK.filter((d) => weekDisplayMode === 'grid' || weekSelectedDay === d.id).map(
                  (d) => (
                    <div key={d.id}>
                      {weekDisplayMode === 'grid' && (
                        <h2 className="weekday">
                          {d.full} · {dateTitle(weekDate(d.id))}
                        </h2>
                      )}
                      {list(getLessonsForWeekday(d.id, weekViewParity), getIsoDateString(weekDate(d.id)))}
                    </div>
                  ),
                )}
              {ready && activeTab === 'calendar' && (
                <>
                  <h3>События семестра</h3>
                  {!calendarEvents.length && <p>Нет событий</p>}
                  {calendarEvents.map((e) => (
                    <article className="block event" key={e.id}>
                      <small>
                        {e.dateTitle} · {e.timeRange}
                      </small>
                      <strong>{e.subject}</strong>
                      <p>
                        {e.eventTypeShort} · {campusRoom(e.room) ? (
                          <button className="campusRoom" onClick={() => openCampus(campusRoom(e.room))}>
                            <MapPin />{e.room}
                          </button>
                        ) : e.room} · {e.teacher}
                      </p>
                    </article>
                  ))}
                  {scheduleMeta?.examsUrl && (
                    <a
                      className="row"
                      href={'https://togudv.ru' + scheduleMeta.examsUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Экзамены на сайте ТОГУ <ArrowUpRight />
                    </a>
                  )}
                </>
              )}
            </>
          )}
          {activeTab === 'settings' && (
            <>
              <h1 className="heading">Настройки</h1>
              <h3>Учёба</h3>
              <div className="block">
                <button className="row" onClick={() => setPanel('groups')}>
                  <Users />
                  Группа<small>{activeGroup.code}</small>
                  <ChevronRight />
                </button>
                <button className="row" onClick={() => setPanel('filters')}>
                  <SlidersHorizontal />
                  Подгруппа<small>{settings.subgroup === 'all' ? 'Все' : settings.subgroup}</small>
                  <ChevronRight />
                </button>
              </div>
              <h3>Уведомления</h3>
              <div className="block">
                <Toggle
                  icon={<Bell />}
                  title="Изменения расписания"
                  value={notificationsEnabled}
                  change={toggleNotificationsMaster}
                />
                {notificationsEnabled && (
                  <>
                    <label className="row">
                      <Clock />
                      Напоминать за
                      <select
                        value={notificationLeadMinutes}
                        onChange={(e) =>
                          updateNotificationLead(Number(e.target.value) as NotificationLeadMinutes)
                        }
                      >
                        {[5, 10, 15, 30].map((m) => (
                          <option key={m} value={m}>
                            {m} мин
                          </option>
                        ))}
                      </select>
                    </label>
                    <Toggle
                      title="Экран блокировки"
                      value={lockScreenOngoingEnabled}
                      change={(v) => {
                        setLockScreenOngoingEnabled(v);
                        localStorage.setItem('togu_notif_ongoing_v1', JSON.stringify(v));
                      }}
                    />
                  </>
                )}
              </div>
              <h3>Вид расписания</h3>
              <div className="block">
                <label className="row">
                  <Moon />
                  Тема
                  <select
                    value={settings.theme}
                    onChange={(e) => updateSettings({ theme: e.target.value as ThemeMode })}
                  >
                    <option value="dark">Графит</option>
                    <option value="oled">Чёрная</option>
                    <option value="light">Светлая</option>
                  </select>
                </label>
                {settingsRows.map(([key, title]) => (
                  <Toggle
                    key={key}
                    title={title}
                    value={settings[key]}
                    change={(v) => updateSettings({ [key]: v })}
                  />
                ))}
              </div>
              <h3>Данные</h3>
              <div className="block">
                <button className="row" onClick={() => setPanel('sync')}>
                  <RefreshCw />
                  Синхронизация
                  <ChevronRight />
                </button>
              </div>
              <p>ТОГУ Minimal · {version}</p>
            </>
          )}
        </section>
        {!modal && toastMessage && (
          <div role="status" className="toast">
            {toastMessage}
          </div>
        )}
        <input hidden ref={fileInputRef} type="file" accept=".html,.htm" onChange={handleHtmlFileUpload} />
      </main>
      <footer>{nav}</footer>
      <dialog
        ref={dialog}
        onCancel={close}
        onClick={(e) => {
          if (e.target === dialog.current) close();
        }}
        aria-labelledby="modalTitle"
      >
        <div className="sheet">
          <div className="between">
            <h2 id="modalTitle">
              {panel === 'groups'
                ? 'Выбор группы'
                : panel === 'filters'
                  ? 'Фильтры'
                  : panel === 'sync'
                    ? 'Синхронизация'
                    : 'Занятие'}
            </h2>
            <button className="round" aria-label="Закрыть" onClick={close}>
              <X />
            </button>
          </div>
          {panel === 'filters' && (
            <>
              {filters}
              <button className="primary" onClick={close}>
                Готово
              </button>
            </>
          )}
          {panel === 'groups' && (
            <>
              <div className="search">
                <Search />
                <input
                  placeholder="Найти группу"
                  value={groupSearchQuery}
                  onChange={(e) => {
                    setGroupSearchQuery(e.target.value);
                    setLimit(40);
                  }}
                />
              </div>
              <div className="tools">
                <select
                  aria-label="Институт"
                  value={selectedInstitute}
                  onChange={(e) => setSelectedInstitute(e.target.value)}
                >
                  <option value="all">Все институты</option>
                  {Array.from(new Set(groupsCatalog.map((g) => g.instituteShort))).map((i) => (
                    <option key={i}>{i}</option>
                  ))}
                </select>
                <select
                  aria-label="Курс"
                  value={selectedCourse}
                  onChange={(e) => setSelectedCourse(Number(e.target.value) || 'all')}
                >
                  <option value="all">Все курсы</option>
                  {Array.from(new Set(groupsCatalog.map((g) => g.course)))
                    .sort((a, b) => a - b)
                    .map((i) => (
                      <option key={i} value={i}>
                        {i} курс
                      </option>
                    ))}
                </select>
                <button
                  className="round"
                  aria-label="Только избранные"
                  aria-pressed={favoritesOnly}
                  onClick={() => setFavoritesOnly(!favoritesOnly)}
                >
                  <Star />
                </button>
              </div>
              {catalogWarning && <p>{catalogWarning}</p>}
              {!groups.length && <div className="empty">Группы не найдены</div>}
              {groups.slice(0, limit).map((g) => (
                <div className="choice" key={g.id}>
                  <button onClick={() => goGroup(g.id)}>
                    <b>{g.code}</b>
                    <small>
                      {g.instituteShort} · {g.course} курс
                    </small>
                    {g.id === activeGroup.id && <Check />}
                  </button>
                  <button
                    className="round"
                    aria-label={'Избранное ' + g.code}
                    aria-pressed={favoriteGroupIds.includes(g.id)}
                    onClick={() => toggleFavoriteGroup(g.id)}
                  >
                    <Star />
                  </button>
                </div>
              ))}
              {groups.length > limit && (
                <button className="primary" onClick={() => setLimit(limit + 40)}>
                  Показать ещё
                </button>
              )}
            </>
          )}
          {panel === 'sync' && (
            <>
              {toastMessage && <p role="status">{toastMessage}</p>}
              <h3>{activeGroup.code}</h3>
              <p>
                {scheduleMeta?.sourceKind === 'user_imported_html'
                  ? 'Импортировано вручную'
                  : 'Последняя сверка с ТОГУ'}
              </p>
              <strong>{syncTime}</strong>
              {syncStatus.isStale && <p>Показана сохранённая копия</p>}
              {scheduleError && <p>{scheduleError}</p>}
              <button
                className="primary"
                disabled={isLoadingSchedule}
                onClick={() => loadGroupSchedule(activeGroup.id, true)}
              >
                {isLoadingSchedule ? 'Обновляем…' : 'Обновить расписание'}
              </button>
              <a
                className="row"
                href={'https://togudv.ru/rasp/groups/' + activeGroup.id + '/'}
                target="_blank"
                rel="noreferrer"
              >
                Сайт ТОГУ
                <ArrowUpRight />
              </a>
              <button className="row" onClick={() => fileInputRef.current?.click()}>
                Импорт HTML
                <Upload />
              </button>
              <details>
                <summary>История изменений</summary>
                {syncStatus.recentChanges.length === 0 && <p>Нет изменений</p>}
                {syncStatus.recentChanges.map((c) => (
                  <p key={c.id}>
                    {formatDateTimeRu(c.detectedAtIso)} · {c.description}
                  </p>
                ))}
              </details>
              <details>
                <summary>Журнал проверок</summary>
                <p>Последняя попытка · {syncStatus.lastCheckedKhabarovsk || '—'}</p>
                {syncStatus.errorLogs.map((e) => (
                  <p key={e.id}>
                    {e.timestampKhabarovsk} · {e.userFriendlyHint}
                  </p>
                ))}
              </details>
            </>
          )}
          {inspectedLesson && (
            <>
              <h3>
                {inspectedLesson.startTime} — {inspectedLesson.endTime} ·{' '}
                {LESSON_TYPE_META[inspectedLesson.type].label}
              </h3>
              <h2>{inspectedLesson.subject}</h2>
              <p>
                {inspectedLesson.overrideNewRoomCode || inspectedLesson.room}
                {!inspectedLesson.overrideNewRoomCode && ' · ' + inspectedLesson.building}
              </p>
              {lessonDestination(inspectedLesson) && (
                <button className="row mapLesson" onClick={() => openCampus(lessonDestination(inspectedLesson))}>
                  <MapIcon />Показать на карте<ChevronRight />
                </button>
              )}
              <p>
                {inspectedLesson.teacher} {inspectedLesson.teacherTitle}
              </p>
              <p>
                {inspectedLesson.dateRange}{' '}
                {inspectedLesson.weekParity !== 'both' && parityLabel(inspectedLesson.weekParity)}
              </p>
              <h3>Моя заметка</h3>
              <textarea
                placeholder="Добавить заметку"
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
              />
              <label className="row">
                Моя отметка
                <select
                  value={overrideStatusDraft}
                  onChange={(e) => setOverrideStatusDraft(e.target.value as LessonOverrideStatus)}
                >
                  <option value="normal">По расписанию</option>
                  <option value="cancelled">Отмена</option>
                  <option value="rescheduled">Перенос</option>
                </select>
              </label>
              {overrideStatusDraft === 'rescheduled' && (
                <>
                  <label className="row">
                    Дата
                    <input
                      type="date"
                      value={overrideNewDateDraft}
                      onChange={(e) => setOverrideNewDateDraft(e.target.value)}
                    />
                  </label>
                  <label className="row">
                    Пара
                    <select
                      value={overrideNewPairDraft}
                      onChange={(e) => setOverrideNewPairDraft(Number(e.target.value))}
                    >
                      {TOGU_BELL_SCHEDULE.map((s) => (
                        <option key={s.pairNumber} value={s.pairNumber}>
                          {s.pairNumber} · {s.start}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="row">
                    Аудитория
                    <input
                      value={overrideNewRoomDraft}
                      onChange={(e) => setOverrideNewRoomDraft(e.target.value)}
                    />
                  </label>
                </>
              )}
              {overrideStatusDraft !== 'normal' && (
                <textarea
                  placeholder="Причина"
                  value={overrideReasonDraft}
                  onChange={(e) => setOverrideReasonDraft(e.target.value)}
                />
              )}
              <button
                className="primary"
                onClick={() => {
                  saveLessonNoteAndOverride(inspectedLesson);
                  close();
                }}
              >
                Сохранить
              </button>
            </>
          )}
        </div>
      </dialog>
      {campus !== null && (
        <React.Suspense fallback={<div role="status" className="toast">Открываем карту…</div>}>
          <Campus room={campus} exit={exitCampus} />
        </React.Suspense>
      )}
    </div>
  );
}

// Send only display fields. The launcher can advance through these offline without a WebView.
export function liveSlots(today: string, lessons: LessonItem[], subgroup: SubgroupFilter, meta: DbGroupSyncMeta) {
  const slots = [];
  const day = parseIsoDate(today);
  for (let i = 0; i < 28; i++, day.setDate(day.getDate() + 1)) {
    const iso = getIsoDateString(day);
    const { parity } = getAcademicWeekInfo(day, meta);
    for (const l of lessons) {
      if (l.overrideStatus === 'cancelled') continue;
      if (subgroup !== 'all' && l.subgroup && l.subgroup !== 'all' && subgroup !== l.subgroup) continue;
      if (l.overrideNewDate) {
        if (l.overrideNewDate !== iso) continue;
      } else if (l.dayOfWeek !== getDayOfWeek1to7(day) ||
        (l.dateFrom && iso < l.dateFrom) || (l.dateTo && iso > l.dateTo) ||
        (l.weekParity !== 'both' && l.weekParity !== parity)) continue;
      const start = toKhabarovskEpochMs(iso, l.overrideNewStartTime || l.startTime);
      const end = toKhabarovskEpochMs(iso, endOf(l));
      const suffix = subgroup === 'all' && l.subgroup && l.subgroup !== 'all' ? ' · ' + l.subgroup + ' п/г' : '';
      if (end > start) slots.push({ start, end, subject: l.subject + suffix, room: l.overrideNewRoomCode || l.room });
    }
  }
  return slots.sort((a, b) => a.start - b.start);
}

function endOf(l: LessonItem) {
  return l.overrideNewStartTime
    ? TOGU_BELL_SCHEDULE.find((s) => s.start === l.overrideNewStartTime)?.end || l.endTime
    : l.endTime;
}

export function lessonPhase(l: LessonItem, iso: string, today: string, minutes: number) {
  if (iso < today || (iso === today && minutes >= toMinutes(endOf(l)))) return 'past';
  if (
    iso === today &&
    minutes >= toMinutes(l.overrideNewStartTime || l.startTime) &&
    l.overrideStatus !== 'cancelled' &&
    (!l.overrideNewDate || l.overrideNewDate === iso)
  )
    return 'now';
  return 'next';
}

function Toggle({
  title,
  icon,
  value,
  change,
}: {
  title: string;
  icon?: React.ReactNode;
  value: boolean;
  change: (v: boolean) => void;
}) {
  return (
    <button className="row" role="switch" aria-checked={value} onClick={() => change(!value)}>
      {icon}
      {title}
      <i />
    </button>
  );
}
