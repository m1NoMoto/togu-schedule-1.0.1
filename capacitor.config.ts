export default {
  plugins: { App: { disableBackButtonHandler: true } },
  android: { path: process.env.GITHUB_ACTIONS ? "android" : ".android-build" },
  "appId": "ru.togudv.schedule.student.minimal",
  "appName": "ТОГУ Minimal",
  "webDir": "dist"
}
