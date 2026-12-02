/*
 * Builds the Android APK and puts it in www/ for download.
 * Removes the old APK first so it doesn't get bundled inside the new one.
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

/* Gradle 8.14 + Capacitor 6 need JDK 17; force IPv4 (Java can't reach the Gradle servers otherwise). */
const env = {
  ...process.env,
  JAVA_HOME: 'C:/Program Files/Microsoft/jdk-17.0.20.101-hotspot',
  JAVA_TOOL_OPTIONS: '-Djava.net.preferIPv4Stack=true',
};
const run = (cmd, cwd) => execSync(cmd, { stdio: 'inherit', cwd, env });

fs.rmSync('www/OutTheDoor.apk', { force: true });
run('npx cap sync android');
run('"' + path.resolve('android', 'gradlew.bat') + '" assembleDebug', path.resolve('android'));
fs.copyFileSync('android/app/build/outputs/apk/debug/app-debug.apk', 'www/OutTheDoor.apk');
console.log('APK ready: www/OutTheDoor.apk');
