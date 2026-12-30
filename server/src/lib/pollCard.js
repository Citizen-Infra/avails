import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Keep the renderer input intentionally small. Never fetch responses or
// consume record-provided HTML, images, meeting links or calendar details.
export function pollCard(poll) {
  const title = String(poll.title || 'Scheduling poll').replace(/\s+/g, ' ').trim().slice(0, 300);
  const zone = poll.timezone || 'UTC';
  const scheduled = Boolean(poll.finalTime);
  const status = scheduled ? 'Scheduled' : 'Open poll';
  let headline, detail;
  if (scheduled) {
    const start = new Date(poll.finalTime);
    headline = start.toLocaleDateString('en-US', {
      weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: zone,
    });
    const time = start.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone });
    detail = `${time}  ·  ${zone}`;
  } else {
    const dates = [...new Set(poll.dates || [])].sort();
    const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    headline = dates.length ? date.formatRange(new Date(dates[0]), new Date(dates.at(-1))) : 'Find a time together';
    const start = poll.timeRange?.start || poll.earliestTime;
    const end = poll.timeRange?.end || poll.latestTime;
    detail = [dates.length > 1 && `${dates.length} dates`, start && end && `${start}–${end}`, zone].filter(Boolean).join('  ·  ');
  }
  return { title, status, headline, detail };
}

let resources;
async function loadResources() {
  // Load the native renderer lazily: HTML previews and the rest of the app
  // must still work if this platform lacks the optional native binary.
  const { createCanvas, GlobalFonts, loadImage } = await import('@napi-rs/canvas');
  const client = new URL('../../../client/', import.meta.url);
  const font = new URL('node_modules/@citizen-infra/design-system/fonts/public-sans-latin-normal.woff2', client);
  if (!GlobalFonts.registerFromPath(fileURLToPath(font), 'Avails Sans')) throw new Error('Missing preview font');
  const svg = await readFile(new URL('public/favicon.svg', client), 'utf8');
  const mark = await loadImage(Buffer.from(svg.replace('<svg ', '<svg width="128" height="128" ')));
  return { createCanvas, mark };
}

function titleLines(ctx, title) {
  const lines = [];
  let line = '';
  for (const word of title.split(' ')) {
    if (line && ctx.measureText(line + ' ' + word).width > 1060) {
      lines.push(line);
      line = '';
    }
    if (line) line += ' ';
    for (const char of word) {
      if (ctx.measureText(line + char).width > 1060) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
  }
  lines.push(line);
  if (lines.length > 3) {
    lines.length = 3;
    const last = [...lines[2]];
    while (last.length && ctx.measureText(last.join('') + '…').width > 1060) last.pop();
    lines[2] = last.join('').trimEnd() + '…';
  }
  return lines;
}

export async function renderPollCard({ title, status, headline, detail }) {
  const { createCanvas, mark } = await (resources ??= loadResources());
  const canvas = createCanvas(1200, 630);
  const ctx = canvas.getContext('2d');
  const font = (size, weight = 700) => { ctx.font = `${weight} ${size}px "Avails Sans", sans-serif`; };
  ctx.fillStyle = '#F4F44D';
  ctx.fillRect(0, 0, 1200, 630);
  ctx.drawImage(mark, 64, 48, 64, 64);
  ctx.fillStyle = '#14233A';
  font(46);
  ctx.fillText('Avails', 144, 97);
  font(32);
  ctx.textAlign = 'right';
  ctx.fillText(status, 1136, 93);
  ctx.textAlign = 'left';
  ctx.fillRect(64, 144, 1072, 2);
  font(88);
  let lines = titleLines(ctx, title);
  const size = lines.length > 2 ? 72 : 88;
  if (size === 72) {
    font(size);
    lines = titleLines(ctx, title);
  }
  const baseline = 292 + size * 0.34 - (lines.length - 1) * size * 0.53;
  lines.forEach((line, i) => ctx.fillText(line, 64, baseline + i * size * 1.06));
  ctx.fillStyle = '#2545EF';
  ctx.fillRect(0, 442, 1200, 188);
  ctx.fillStyle = '#FFFFFF';
  font(52);
  ctx.fillText(headline, 64, 520, 1072);
  font(34, 400);
  ctx.fillText(detail, 64, 582, 1072);
  return canvas.encode('png');
}
