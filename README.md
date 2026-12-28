![ТОГУ Minimal — пример расписания на Android](docs/cover.svg)

<p align="center">
  <a href="https://github.com/m1NoMoto/togu-schedule-1.0.1/releases/download/v1.0.1/togu-schedule-1.0.1.apk"><strong>Скачать APK · 1.0.1</strong></a>　·　
  <a href="https://github.com/m1NoMoto/togu-schedule-1.0.1/releases">Все версии</a>　·　
  <a href="https://togudv.ru/rasp/groups/">Расписание на сайте ТОГУ</a>
</p>

**ТОГУ Minimal** — неофициальное приложение для студентов Тихоокеанского государственного университета в Хабаровске. Выберите группу и подгруппу, чтобы посмотреть пары на день или неделю. К занятию можно добавить личную заметку.

## Какую версию выбрать

| Версия | Что в ней есть |
| --- | --- |
| [1.0.1 · Android 7+](https://github.com/m1NoMoto/togu-schedule-1.0.1/releases/tag/v1.0.1) | Первая тестовая сборка. Список пар, календарь и фильтры по подгруппам. APK весит 4,09 МиБ. |
| [Minimal 1.1.0 · в разработке](https://github.com/m1NoMoto/togu-schedule-1.0.1/tree/dark-minimalism) | Тёмный интерфейс, свайпы между днями, виджет 5×2 и карта главного корпуса. На обложке показан пример нового оформления. |

> В ранней сборке встречаются демонстрационные и сохранённые данные. Перед поездкой в университет проверьте дату, время и аудиторию по [официальному расписанию](https://togudv.ru/rasp/groups/).

## Установка на Android

1. Скачайте файл **togu-schedule-1.0.1.apk** из раздела **Assets** на [странице выпуска](https://github.com/m1NoMoto/togu-schedule-1.0.1/releases/tag/v1.0.1).
2. Откройте файл на телефоне. В установщике Android эта сборка обозначена как **1.0**.
3. Выберите свою группу и подгруппу. Во вкладке «Неделя» проверьте числитель или знаменатель.

## Для разработчиков

Ветка `main` содержит исходную веб-версию на React и TypeScript. Для локального запуска установите Node.js 22 и выполните в каталоге проекта следующие команды.

```sh
npm install
npm run server
```

Оставьте сервер на порту 3001 запущенным. Во втором терминале выполните `npm run dev` и откройте [localhost:5173](http://localhost:5173).

[План работ](ROADMAP.md) · [Ограничения](LIMITATIONS.md) · [Руководство по сборке](RELEASE_AND_DEPLOYMENT_GUIDE.md) · [Разработка для Android](https://github.com/m1NoMoto/togu-schedule-1.0.1/blob/dark-minimalism/ANDROID_PILOT.md)
