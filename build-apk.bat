@echo off
call npm ci || exit /b 1
call npm run android:sync || exit /b 1
cd .android-build || exit /b 1
call gradlew.bat assembleDebug || exit /b 1
echo APK: .android-build\app\build\outputs\apk\debug\app-debug.apk
