import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const dir = process.env.GITHUB_ACTIONS ? 'android' : '.android-build';
const command = existsSync(dir + '/gradlew') ? 'sync' : 'add';
execFileSync(process.execPath, ['node_modules/@capacitor/cli/bin/capacitor', command, 'android'], { stdio: 'inherit' });
