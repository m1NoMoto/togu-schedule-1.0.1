// Capacitor regenerates Gradle files both locally and in the APK workflow.
import { readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const [major, minor, patch] = version.split('.').map(Number);
const code = major * 10000 + minor * 100 + patch;
const dir = process.env.GITHUB_ACTIONS ? 'android' : '.android-build';
const path = dir + '/app/build.gradle';
const gradle = readFileSync(path, 'utf8');
if (!/versionCode \d+/.test(gradle) || !/versionName "[^"]+"/.test(gradle)) {
  throw new Error('Не удалось определить версию Android');
}
writeFileSync(path, gradle.replace(/versionCode \d+/, 'versionCode ' + code)
  .replace(/versionName "[^"]+"/, 'versionName "' + version + '"'));

// A leading dot in the local build directory is not a valid Gradle project name.
const settings = dir + '/settings.gradle';
const contents = readFileSync(settings, 'utf8');
if (!/rootProject\.name\s*=/.test(contents)) {
  writeFileSync(settings, "rootProject.name = 'ToguMinimal'\n" + contents);
}
