#!/usr/bin/env bash
set -e
npm ci
npm run android:sync
cd .android-build
./gradlew assembleDebug
echo "APK: .android-build/app/build/outputs/apk/debug/app-debug.apk"
