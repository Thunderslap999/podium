'use strict';
/*
 * End-to-end smoke test: opens the demo deck in Podium, records a few seconds of it,
 * then checks the saved video. Uses a temporary profile and never opens the microphone.
 *
 *   npm run test:smoke                 results go to a temporary folder
 *   npm run test:smoke -- some/folder  keep the screenshots and video there
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const out = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'podium-smoke-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-profile-'));
const resultFile = path.join(out, 'result.json');
const TIMEOUT = 60000;

fs.mkdirSync(out, { recursive: true });
fs.rmSync(resultFile, { force: true });
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ micId: 'none', resolution: '1080', fps: 30, saveDir: out }));

function check(ok, message) {
  console.log((ok ? 'ok    ' : 'FAIL  ') + message);
  if (!ok) process.exitCode = 1;
}

const app = spawn(require('electron'), ['--user-data-dir=' + profile, root, path.join(root, 'examples', 'demo.html')], {
  env: { ...process.env, PODIUM_TEST: out, PODIUM_TEST_MODE: 'record' },
  stdio: 'inherit'
});
const timer = setTimeout(() => { check(false, `finished within ${TIMEOUT / 1000} s`); app.kill(); }, TIMEOUT);

app.on('error', e => { clearTimeout(timer); check(false, 'Podium started: ' + e.message); });
app.on('close', () => {
  clearTimeout(timer);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* the system cleans its temp folder */ }
  if (!fs.existsSync(resultFile)) return check(false, 'Podium reported a result');

  const r = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  console.log(r);
  if (r.error) return check(false, 'recording succeeded: ' + r.error);
  check(fs.existsSync(r.file), 'video file exists');
  check(r.duration > 5, 'video is longer than 5 s');

  // Decode the whole file, so a truncated or corrupt video fails the test.
  const ff = spawnSync(require('ffmpeg-static'), ['-hide_banner', '-i', r.file, '-f', 'null', '-'], { encoding: 'utf8' });
  check(ff.status === 0, 'video decodes without errors');
  check(/Video: h264.*1920x1080/.test(ff.stderr), 'video is 1920x1080 H.264');
  for (const shot of ['home.png', 'presenter-idle.png', 'presenter-rec.png']) check(fs.existsSync(path.join(out, shot)), shot + ' captured');
  console.log('Output: ' + out);
});
