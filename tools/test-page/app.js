/* 本地测试页：用 Canvas 画一个“假视频”，音频来自 test-speech.m4a。 */
const audio = document.getElementById('audio');
const playBtn = document.getElementById('playBtn');
const playHint = document.getElementById('playHint');
const progressBar = document.getElementById('progressBar');
const timeLabel = document.getElementById('timeLabel');
const canvas = document.getElementById('stage');
const ctx = canvas.getContext('2d');

let playing = false;

function format(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

playBtn.addEventListener('click', async () => {
  try {
    if (audio.paused) {
      await audio.play();
    } else {
      audio.pause();
    }
  } catch (error) {
    playHint.textContent = `播放失败：${error.message}`;
  }
});

audio.addEventListener('play', () => {
  playing = true;
  playBtn.textContent = '❚❚ 暂停';
  playBtn.style.opacity = '0.55';
  playHint.textContent = '正在播放。现在点击浏览器工具栏里的插件图标 → 开始翻译';
});
audio.addEventListener('pause', () => {
  playing = false;
  playBtn.textContent = '▶ 继续播放';
  playBtn.style.opacity = '1';
});
audio.addEventListener('timeupdate', () => {
  progressBar.style.width = `${(audio.currentTime / (audio.duration || 30)) * 100}%`;
  timeLabel.textContent = `${format(audio.currentTime)} / ${format(audio.duration)}`;
});
audio.addEventListener('loadedmetadata', () => {
  timeLabel.textContent = `00:00 / ${format(audio.duration)}`;
});

let t = 0;
function draw() {
  const w = canvas.width;
  const h = canvas.height;
  t += 0.016;

  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#0b1224');
  g.addColorStop(0.55, '#111a33');
  g.addColorStop(1, '#1b1035');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // 动态光斑
  const cx = w * (0.5 + Math.sin(t * 0.35) * 0.22);
  const cy = h * (0.45 + Math.cos(t * 0.27) * 0.14);
  const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, w * 0.55);
  halo.addColorStop(0, 'rgba(59,130,246,.22)');
  halo.addColorStop(0.45, 'rgba(124,58,237,.12)');
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, w, h);

  // 音频波形条
  const bars = 56;
  const bw = w / bars;
  for (let i = 0; i < bars; i += 1) {
    const a = playing ? 1 : 0.35;
    const amp =
      (Math.sin(i * 0.75 + t * 3.1) * 0.5 + 0.5) *
      (Math.sin(i * 0.21 - t * 1.7) * 0.5 + 0.5) *
      h * 0.22 * a +
      4;
    ctx.fillStyle = `rgba(147,197,253,${0.12 + (i / bars) * 0.22})`;
    ctx.fillRect(i * bw + 2, h * 0.72 - amp / 2, bw - 4, amp);
  }

  ctx.fillStyle = 'rgba(255,255,255,.9)';
  ctx.font = '600 42px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('LIVE  TRANSLATION  DEMO', w / 2, h * 0.46);
  ctx.fillStyle = 'rgba(148,163,184,.75)';
  ctx.font = '400 20px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText('30 秒英文旁白 · 适合测试实时字幕', w / 2, h * 0.52);

  requestAnimationFrame(draw);
}
draw();
