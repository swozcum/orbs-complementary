const DISCORD_API = 'https://discord.com/api/v10';

const CLIENT_VERSION = '1.0.9181', CHROME = '128.0.6613.186', ELECTRON = '32.2.7';
const BASE_HEADERS = {
  'Content-Type': 'application/json',
  'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/${CLIENT_VERSION} Chrome/${CHROME} Electron/${ELECTRON} Safari/537.36`,
  'origin': 'https://discord.com',
  'referer': 'https://discord.com/channels/@me',
  'x-discord-locale': 'en-US',
  'accept-language': 'en-US',
  'x-super-properties': Buffer.from(JSON.stringify({
    os: 'Windows', browser: 'Discord Client', release_channel: 'stable',
    client_version: CLIENT_VERSION, client_build_number: 417969,
  })).toString('base64'),
};

const DESKTOP = ['PLAY_ON_DESKTOP', 'PLAY_ON_DESKTOP_V2'];
const VIDEO = ['WATCH_VIDEO', 'WATCH_VIDEO_ON_MOBILE'];
const SUPPORTED = [...DESKTOP, ...VIDEO];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function headers(token) { return { ...BASE_HEADERS, Authorization: token }; }

async function get(token, endpoint) {
  try {
    const r = await fetch(`${DISCORD_API}${endpoint}`, { headers: headers(token) });
    const body = await r.json().catch(() => ({}));
    return { status: r.status, body };
  } catch { return { status: 0, body: {} }; }
}

async function post(token, endpoint, data = {}) {
  try {
    const r = await fetch(`${DISCORD_API}${endpoint}`, {
      method: 'POST', headers: headers(token), body: JSON.stringify(data),
    });
    const body = await r.json().catch(() => ({}));
    return { status: r.status, body };
  } catch { return { status: 0, body: {} }; }
}

function taskCfg(q) { return q.config?.task_config_v2 ?? q.config?.task_config ?? null; }
function taskKeys(q) { const tc = taskCfg(q); return tc?.tasks ? Object.keys(tc.tasks) : []; }
function questAdi(q) { return q.config?.messages?.quest_name ?? q.id; }

async function fetchTag(token) {
  const { status, body } = await get(token, '/users/@me');
  if (status === 200) return body.global_name || body.username || body.id || 'unknown';
  return 'unknown';
}

async function fetchQuests(token) {
  const { status, body } = await get(token, '/quests/@me');
  if (status === 401 || status === 403) return 'DEAD';
  if (status !== 200) return null;
  const list = Array.isArray(body?.quests) ? body.quests
    : Array.isArray(body) ? body
    : Object.values(body ?? {}).filter((v) => v?.id);
  const now = Date.now();
  return list.filter((q) => {
    if (!q?.id || !q.config) return false;
    if (q.config.expires_at && new Date(q.config.expires_at) <= now) return false;
    if (q.user_status?.completed_at) return false;
    const keys = taskKeys(q);
    return keys.length && keys.some((k) =>
      SUPPORTED.includes(k) ||
      ['STREAM_ON_DESKTOP', 'PLAY_ACTIVITY', 'PLAY_ON_XBOX', 'PLAY_ON_PLAYSTATION'].includes(k)
    );
  });
}

async function enroll(token, questId, log, isIptal) {
  for (const loc of [2, 9, 11]) {
    if (isIptal()) return false;
    const { status, body } = await post(token, `/quests/${questId}/enroll`, { location: loc });
    if (status === 200 || status === 201) return true;
    log(`  enroll loc:${loc} → ${status} ${JSON.stringify(body).slice(0, 200)}`, 'uyari');
    if (status === 400 || status === 401 || status === 403) break;
  }
  return false;
}

async function doVideo(token, quest, log, durum, isIptal) {
  const tc = taskCfg(quest), taskName = VIDEO.find((t) => tc?.tasks?.[t]);
  if (!taskName) return { ok: false, reason: 'video task yok' };
  const target = tc.tasks[taskName].target;
  const ad = questAdi(quest);
  let done = quest.user_status?.progress?.[taskName]?.value ?? 0;
  log(`📹 "${ad}" — Video görevi, hedef: ${target}s`, 'bilgi');
  while (done < target) {
    if (isIptal()) return { ok: false, reason: 'iptal' };
    const ts = Math.min(target, done + 12);
    const { status, body } = await post(token, `/quests/${quest.id}/video-progress`, { timestamp: ts });
    if (status === 401 || status === 403) return { ok: false, reason: `${status}` };
    if (status !== 200) return { ok: false, reason: `api ${status}` };
    const nv = body?.progress?.[taskName]?.value;
    done = (nv !== undefined && nv > done) ? nv : ts;
    log(`📹 ${Math.floor(done)}/${target}s`, 'bilgi');
    durum({ phase: 'video', quest: ad, done: Math.floor(done), target });
    if (body?.progress?.[taskName]?.completed_at || done >= target) break;
    await sleep(1000);
  }
  if (isIptal()) return { ok: false, reason: 'iptal' };
  await post(token, `/quests/${quest.id}/video-progress`, { timestamp: target });
  return { ok: true };
}

async function doDesktop(token, quest, log, durum, isIptal) {
  const tc = taskCfg(quest), taskName = DESKTOP.find((t) => tc?.tasks?.[t]);
  if (!taskName) return { ok: false, reason: 'desktop task yok' };
  const target = tc.tasks[taskName].target;
  const ad = questAdi(quest);
  const key = `call:${quest.id}:1`;
  let done = quest.user_status?.progress?.[taskName]?.value ?? 0;
  log(`🎮 "${ad}" — Desktop görevi, hedef: ${target}s`, 'bilgi');
  let fails = 0;
  while (done < target) {
    if (isIptal()) return { ok: false, reason: 'iptal' };
    const { status, body } = await post(token, `/quests/${quest.id}/heartbeat`, { stream_key: key, terminal: false });
    if (status === 401) return { ok: false, reason: 'heartbeat 401' };
    if (status === 403) {
      if (++fails >= 5) return { ok: false, reason: 'heartbeat 403 (5x)' };
      await sleep(15000); continue;
    }
    if (status !== 200) return { ok: false, reason: `heartbeat ${status}` };
    fails = 0;
    const nv = body?.progress?.[taskName]?.value ?? body?.stream_progress_seconds;
    if (nv !== undefined) done = nv;
    log(`🎮 ${Math.floor(done)}/${target}s`, 'bilgi');
    durum({ phase: 'desktop', quest: ad, done: Math.floor(done), target });
    if (body?.progress?.[taskName]?.completed_at || done >= target) break;
    await sleep(30000);
    if (isIptal()) return { ok: false, reason: 'iptal' };
  }
  if (isIptal()) return { ok: false, reason: 'iptal' };
  await post(token, `/quests/${quest.id}/heartbeat`, { stream_key: key, terminal: true });
  return { ok: true };
}

function calistir(token, logCallback, durumCallback, bildirimCallback) {
  let iptal = false;

  function log(mesaj, tip = 'bilgi') {
    if (typeof logCallback === 'function') logCallback(mesaj, tip);
  }

  function durum(d) {
    if (typeof durumCallback === 'function') durumCallback(d);
  }

  function bildirim(b) {
    if (typeof bildirimCallback === 'function') bildirimCallback(b);
  }

  function iptalEt() { iptal = true; }

  const promise = new Promise((resolve) => {
    (async () => {
      const tag = await fetchTag(token);
      log(`👤 ${tag} — görevler kontrol ediliyor...`, 'bilgi');
      durum({ tag, phase: 'tarama' });

      if (iptal) {
        return { basarili: false, tag, completed: 0, skipped: 0, errors: 0, fatal: 'iptal' };
      }

      const quests = await fetchQuests(token);
      if (quests === 'DEAD') {
        log(`❌ ${tag} — token geçersiz, atlanıyor`, 'hata');
        return { basarili: false, tag, completed: 0, skipped: 0, errors: 1, fatal: 'Token geçersiz' };
      }
      if (!quests) {
        log(`❌ ${tag} — API hatası`, 'hata');
        return { basarili: false, tag, completed: 0, skipped: 0, errors: 1, fatal: 'API hatası' };
      }
      if (!quests.length) {
        log(`ℹ️ ${tag} — aktif görev yok`, 'bilgi');
        durum({ tag, phase: 'bitti', completed: 0, skipped: 0, errors: 0 });
        return { basarili: true, tag, completed: 0, skipped: 0, errors: 0 };
      }

      log(`📋 ${tag} — ${quests.length} görev bulundu`, 'bilgi');
      let completed = 0, skipped = 0, errors = 0;

      for (const q of quests) {
        if (iptal) break;
        const keys = taskKeys(q);
        const ad = questAdi(q);

        if (!q.user_status?.enrolled_at) {
          log(`📝 "${ad}" — enroll...`, 'bilgi');
          durum({ tag, quest: ad, phase: 'enroll' });
          if (!await enroll(token, q.id, log, () => iptal)) {
            log(`❌ "${ad}" — enroll başarısız`, 'hata');
            errors++;
            durum({ tag, completed, skipped, errors });
            continue;
          }
          await sleep(2000);
        }

        const sup = keys.find((k) => SUPPORTED.includes(k));
        if (!sup) {
          log(`⚠️ "${ad}" — desteklenmiyor (${keys[0]}), atlanıyor`, 'uyari');
          skipped++;
          durum({ tag, completed, skipped, errors });
          continue;
        }

        log(`▶️ "${ad}" [${sup}]`, 'bilgi');
        durum({ tag, quest: ad, phase: sup, done: 0, target: taskCfg(q)?.tasks?.[sup]?.target });

        const res = VIDEO.includes(sup)
          ? await doVideo(token, q, log, (d) => durum({ tag, ...d }), () => iptal)
          : await doDesktop(token, q, log, (d) => durum({ tag, ...d }), () => iptal);

        if (iptal) break;

        if (res.ok) {
          completed++;
          log(`✅ "${ad}" — tamamlandı`, 'basari');
          const cr = await post(token, `/quests/${q.id}/claim-reward`, { location: 2, platform: '0' });
          if (cr.status === 200 || cr.status === 201) {
            log(`🎁 "${ad}" — ödül alındı`, 'basari');
            bildirim({ baslik: '🎁 Ödül alındı', mesaj: `Quest tamamlandı: ${ad}` });
          }
        } else {
          errors++;
          log(`❌ "${ad}" — ${res.reason}`, 'hata');
        }
        durum({ tag, completed, skipped, errors });
        await sleep(2000);
      }

      if (iptal) {
        log(`⛔ ${tag} — işlem durduruldu`, 'uyari');
        return { basarili: false, tag, completed, skipped, errors, fatal: 'iptal' };
      }

      log(`📊 ${tag} — ✅${completed} ⏭️${skipped} ❌${errors}`, 'bilgi');
      durum({ tag, phase: 'bitti', completed, skipped, errors });
      return { basarili: true, tag, completed, skipped, errors };
    })().then(resolve).catch((err) => {
      log(`💥 Beklenmedik hata: ${err.message}`, 'hata');
      resolve({ basarili: false, tag: '', completed: 0, skipped: 0, errors: 1, fatal: err.message });
    });
  });

  return { promise, iptalEt };
}

module.exports = { calistir };
