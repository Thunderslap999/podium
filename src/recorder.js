'use strict';
/*
 * Slideshow recorder.
 * Captures an offscreen copy of the deck at a fixed resolution (frames are rendered by
 * Chromium, not screen-grabbed, so the video is pixel-sharp and has no app chrome),
 * encodes it to H.264 with ffmpeg (hardware VideoToolbox on macOS), then muxes in the
 * narration recorded by the presenter window.
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

let FF = null;
function ffmpegPath() {
  if (FF) return FF;
  let p = require('ffmpeg-static');
  p = p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
  FF = p;
  return p;
}

let ENC = null;
function encoder() {
  if (ENC) return ENC;
  try {
    const out = spawnSync(ffmpegPath(), ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout || '';
    ENC = out.includes('h264_videotoolbox') ? 'videotoolbox' : 'x264';
  } catch (e) { ENC = 'x264'; }
  return ENC;
}

const BITRATE = { 720: 8, 1080: 16, 1440: 28, 2160: 50 }; // Mbit/s at 30 fps

function stamp() {
  const d = new Date(), z = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} at ${z(d.getHours())}.${z(d.getMinutes())}.${z(d.getSeconds())}`;
}
function run(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg failed: ' + err.slice(-600))));
  });
}

class Recorder {
  constructor({ win, width, height, fps, outDir, name }) {
    this.win = win;
    this.wc = win.webContents;
    this.W = width; this.H = height;
    this.fps = fps;
    this.outDir = outDir;
    this.name = (name || 'Slideshow').replace(/[\\/:*?"<>|]/g, '-');
    this.latest = null;
    this.size = null;
    this.lock = null;
    this.waiters = [];
    this.state = 'preparing';
    this.written = 0;
    this.paused = 0;
    this.err = '';
    this.audio = null;
    this.audioStart = null;
    this.onStatus = () => {};
    this.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-'));
    this.vfile = path.join(this.tmp, 'video.mp4');
    this.afile = path.join(this.tmp, 'audio.webm');

    this.wc.setFrameRate(Math.min(60, Math.max(this.fps, 30)));
    this.wc.on('paint', (e, dirty, image) => {
      const s = image.getSize();
      if (this.lock && (s.width !== this.lock.w || s.height !== this.lock.h)) return;
      this.latest = image.toBitmap();
      this.size = s;
      const w = this.waiters; this.waiters = [];
      w.forEach(f => f(s));
    });
  }

  nextFrame(timeout = 4000) {
    return new Promise(res => {
      const t = setTimeout(() => res(this.size), timeout);
      this.waiters.push(s => { clearTimeout(t); res(s); });
      try { this.wc.invalidate(); } catch (e) {}
    });
  }

  /* Make sure frames arrive at exactly the target pixel size (Retina renders at 2x). */
  async settle() {
    let s = await this.nextFrame();
    if (!s) throw new Error('The recorder did not receive any frames.');
    s = (await this.nextFrame(600)) || s; // first paint can be transient
    // frames = window size (DIP) × device scale; nudge the window until frames match the target pixels
    for (let attempt = 0; attempt < 4 && s && Math.abs(s.width - this.W) > 4; attempt++) {
      const cur = this.win.getContentSize()[0] || this.W;
      const k = s.width / cur;
      const w = Math.round(this.W / k), h = Math.round(this.H / k);
      if (!Number.isFinite(w) || !Number.isFinite(h) || w < 160) break;
      this.win.setContentSize(w, h);
      for (let i = 0; i < 20; i++) {
        s = await this.nextFrame(800);
        if (s && (Math.abs(s.width - this.W) <= 4 || Math.abs(s.width / w - k) < 0.01)) break;
      }
    }
    return s; // if size still differs, ffmpeg scales to the exact target
  }

  start() {
    const { width: fw, height: fh } = this.size;
    this.lock = { w: fw, h: fh };
    this.encoder = encoder();
    const br = Math.round(BITRATE[this.H] * (this.fps > 30 ? 1.5 : 1));
    const vcodec = this.encoder === 'videotoolbox'
      ? ['-c:v', 'h264_videotoolbox', '-b:v', br + 'M', '-maxrate', Math.round(br * 1.5) + 'M', '-bufsize', br * 2 + 'M', '-profile:v', 'high', '-allow_sw', '1']
      : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-tune', 'animation', '-profile:v', 'high'];
    const args = [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', `${fw}x${fh}`, '-r', String(this.fps), '-i', 'pipe:0',
      '-vf', `scale=${this.W}:${this.H}:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p`,
      ...vcodec,
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
      '-movflags', '+faststart', this.vfile
    ];
    this.ff = spawn(ffmpegPath(), args, { stdio: ['pipe', 'ignore', 'pipe'] });
    this.ff.stderr.on('data', d => { this.err += d; if (this.err.length > 20000) this.err = this.err.slice(-8000); });
    this.ff.stdin.on('error', () => {});
    this.ffDone = new Promise(r => this.ff.on('close', r));
    this.t0 = Date.now();
    this.state = 'recording';
    this.timer = setInterval(() => this.tick(), 4);
    this.statusTimer = setInterval(() => this.onStatus(this.status()), 250);
    this.onStatus(this.status());
    return this.t0;
  }

  tick() {
    if (this.state !== 'recording' || !this.latest) return;
    const want = Math.floor((Date.now() - this.t0 - this.paused) * this.fps / 1000);
    let n = 0;
    while (this.written < want && n < 8) { this.ff.stdin.write(this.latest); this.written++; n++; }
  }

  elapsed() {
    if (!this.t0) return 0;
    const now = this.state === 'paused' ? this.pauseAt : Date.now();
    return Math.max(0, now - this.t0 - this.paused);
  }
  status() { return { state: this.state, elapsed: this.elapsed(), encoder: this.encoder, width: this.W, height: this.H, fps: this.fps }; }

  pause() { if (this.state === 'recording') { this.tick(); this.pauseAt = Date.now(); this.state = 'paused'; this.onStatus(this.status()); } }
  resume() { if (this.state === 'paused') { this.paused += Date.now() - this.pauseAt; this.state = 'recording'; this.onStatus(this.status()); } }

  writeAudio(buf) {
    if (!this.audio) this.audio = fs.createWriteStream(this.afile);
    this.audio.write(buf);
  }

  async finish() {
    if (this.state === 'recording') this.tick();
    clearInterval(this.timer); clearInterval(this.statusTimer);
    this.state = 'saving'; this.onStatus(this.status());
    this.ff.stdin.end();
    const code = await this.ffDone;
    if (code !== 0) throw new Error('Video encoding failed. ' + this.err.slice(-500));
    if (this.audio) await new Promise(r => this.audio.end(r));

    fs.mkdirSync(this.outDir, { recursive: true });
    let out = path.join(this.outDir, `${this.name} ${stamp()}.mp4`);
    let i = 2;
    while (fs.existsSync(out)) out = path.join(this.outDir, `${this.name} ${stamp()} (${i++}).mp4`);

    const hasAudio = !!this.audio && fs.existsSync(this.afile) && fs.statSync(this.afile).size > 2000;
    if (hasAudio) {
      const off = ((this.audioStart || this.t0) - this.t0) / 1000;
      const ain = off >= 0 ? ['-itsoffset', off.toFixed(3), '-i', this.afile] : ['-ss', (-off).toFixed(3), '-i', this.afile];
      await run(['-hide_banner', '-loglevel', 'error', '-y', '-i', this.vfile, ...ain,
        '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
        '-movflags', '+faststart', out]);
    } else {
      fs.copyFileSync(this.vfile, out);
    }
    this.cleanup();
    this.state = 'done';
    const result = { file: out, duration: this.written / this.fps, audio: hasAudio, width: this.W, height: this.H, fps: this.fps, encoder: this.encoder };
    this.onStatus({ ...this.status(), ...result });
    return result;
  }

  cancel() {
    clearInterval(this.timer); clearInterval(this.statusTimer);
    try { if (this.ff) this.ff.kill('SIGKILL'); } catch (e) {}
    try { if (this.audio) this.audio.destroy(); } catch (e) {}
    this.state = 'cancelled';
    setTimeout(() => this.cleanup(), 500);
  }
  cleanup() { try { fs.rmSync(this.tmp, { recursive: true, force: true }); } catch (e) {} }
}

module.exports = { Recorder, ffmpegPath, encoder };
