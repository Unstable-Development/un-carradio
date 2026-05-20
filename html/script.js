'use strict';

// ── Constants ─────────────────────────────────────────────────────────────
const SAVE_KEY = 'un-radio-tracks';

// ── State ─────────────────────────────────────────────────────────────────
let volume        = 0.5;
let currentUrl    = '';
let currentName        = '';
let currentDisplayName = '';
let isLive             = false;
let playState     = 'stopped'; // 'playing' | 'paused' | 'stopped'
let currentLiveMixerName = null; // which DJ mixer the player is tuned to (for mic channel)

// Playlist
let playlist      = [];  // [{ url, name, ctx }]  ctx = station label for LCD status line
let playlistIndex = -1;

// Elapsed-time counter (no duration available from xsound)
let playStartWall = 0;
let accumulatedMs = 0;
let timerInterval = null;

// ── NUI bridge ────────────────────────────────────────────────────────────
const nuiFetch = async (action, data = {}) => {
    try {
        const r = await fetch(`https://un-carradio/${action}`, {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify(data),
        });
        return await r.json();
    } catch { return {}; }
};

// ── Elapsed-time helpers ──────────────────────────────────────────────────
function startTimer() {
    clearInterval(timerInterval);
    playStartWall = Date.now();
    accumulatedMs = 0;
    timerInterval = setInterval(tickTimer, 500);
    document.getElementById('lcdBarFill').classList.add('playing');
}

function pauseTimer() {
    accumulatedMs += Date.now() - playStartWall;
    clearInterval(timerInterval);
    timerInterval = null;
    document.getElementById('lcdBarFill').classList.remove('playing');
}

function resumeTimer() {
    playStartWall = Date.now();
    timerInterval = setInterval(tickTimer, 500);
    document.getElementById('lcdBarFill').classList.add('playing');
}

function resetTimer() {
    clearInterval(timerInterval);
    timerInterval  = null;
    accumulatedMs  = 0;
    playStartWall  = 0;
    document.getElementById('lcdTime').textContent = '0:00';
    document.getElementById('lcdBarFill').classList.remove('playing');
}

function tickTimer() {
    const total = accumulatedMs + (Date.now() - playStartWall);
    const s     = Math.floor(total / 1000);
    document.getElementById('lcdTime').textContent =
        Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

// ── LCD helpers ───────────────────────────────────────────────────────────
function setLcd(status, name) {
    document.getElementById('lcdStatus').textContent = status;
    document.getElementById('lcdName').textContent   = name;
}

function showLivePill(show) {
    document.getElementById('livePill').classList.toggle('show', show);
}

// ── Transport button visual states ────────────────────────────────────────
function setTransportState(state) {
    playState = state;
    document.getElementById('playBtn').classList.toggle('t-active',  state === 'playing');
    document.getElementById('pauseBtn').classList.toggle('t-active', state === 'paused');
    document.getElementById('stopBtn').classList.toggle('t-active',  state === 'stopped');
}

// ── HTML-escape helper (prevents XSS from server-supplied track titles) ──
function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// ── URL → song name helper ───────────────────────────────────────────────
function nameFromUrl(url) {
    try {
        const path  = new URL(url).pathname;
        const parts = path.split('/').filter(Boolean);
        const file  = decodeURIComponent(parts[parts.length - 1] || '');
        if (!/\.(mp3|ogg|wav|flac|aac|m4a)$/i.test(file)) return null;
        return file
            .replace(/\.[^.]+$/, '')           // strip extension
            .replace(/^\d+\s*[-\u2013.]\s*/, '') // strip "01 - " / "01. "
            .replace(/^\d+\s+/, '')             // strip plain "01 "
            .trim() || null;
    } catch { return null; }
}

// ── Core actions ──────────────────────────────────────────────────────────
// Returns true if the title string is an un-resolved URL fallback (not a real title).
function isRawFallback(t) {
    if (!t) return true;
    // Matches patterns like "YouTube – videoId" produced by extractName
    return /^YouTube\s*[\u2013\-]/i.test(t);
}

function tuneIn(url, stationName, live, trackTitle, elapsed) {
    // Switching to a non-live station — release any active DJ mic channel subscription.
    // (Live → live switches are handled by the TUNE button click handler before calling tuneIn.)
    if (!live && currentLiveMixerName) {
        nuiFetch('leaveLiveStation', { mixerName: currentLiveMixerName });
        currentLiveMixerName = null;
    }
    const trackName    = !live ? nameFromUrl(url) : null;
    currentUrl         = url;
    currentName        = stationName;
    isLive             = live;

    let statusLine;
    if (live) {
        // Always embed station name in the status line
        statusLine         = '\u25cf ' + stationName + ' \u2022 LIVE';
        // Only show trackTitle if it looks like a real title, not a raw URL fallback
        currentDisplayName = (!isRawFallback(trackTitle)) ? trackTitle : stationName;
    } else if (trackName && trackName !== stationName) {
        statusLine         = '\u25cf ' + stationName;
        currentDisplayName = trackTitle || trackName || stationName;
    } else {
        statusLine         = '\u25cf PLAYING';
        currentDisplayName = trackTitle || trackName || stationName;
    }
    setLcd(statusLine, currentDisplayName);
    showLivePill(live);
    setTransportState('playing');
    startTimer();

    nuiFetch('playStation', { url, volume, elapsed: elapsed || 0 });
    refreshActiveStyling();
    renderSaved();
}

function pause() {
    if (playState !== 'playing') return;
    setLcd('⏸  PAUSED', currentDisplayName);
    setTransportState('paused');
    pauseTimer();
    nuiFetch('pauseStation', {});
}

function resume() {
    if (playState !== 'paused') return;
    let statusLine;
    if (isLive) {
        statusLine = '\u25cf ' + currentName + ' \u2022 LIVE';
    } else if (currentDisplayName !== currentName) {
        statusLine = '● ' + currentName;
    } else {
        statusLine = '● PLAYING';
    }
    setLcd(statusLine, currentDisplayName);
    setTransportState('playing');
    resumeTimer();
    nuiFetch('resumeStation', {});
}

function stop() {
    currentUrl         = '';
    currentDisplayName = '';
    isLive             = false;
    setLcd('STANDBY', '--- NO SIGNAL ---');
    showLivePill(false);
    document.getElementById('voicePill').classList.remove('show');
    setTransportState('stopped');
    resetTimer();
    nuiFetch('stopStation', {});
    // Leave the DJ's mic channel if we were tuned to a live station
    if (currentLiveMixerName) {
        nuiFetch('leaveLiveStation', { mixerName: currentLiveMixerName });
        currentLiveMixerName = null;
    }
    refreshActiveStyling();
    renderSaved();
}

// ── Playlist navigation ──────────────────────────────────────────────────
function playPlaylistItem(index) {
    if (!playlist.length) return;
    // Playlist tracks are never live; release any active DJ mic channel subscription.
    if (currentLiveMixerName) {
        nuiFetch('leaveLiveStation', { mixerName: currentLiveMixerName });
        currentLiveMixerName = null;
    }
    playlistIndex = ((index % playlist.length) + playlist.length) % playlist.length;
    const item = playlist[playlistIndex];

    currentUrl         = item.url;
    currentName        = item.ctx || item.name;
    currentDisplayName = item.name;
    isLive             = false;

    const statusLine = item.ctx ? '\u25cf ' + item.ctx : '\u25cf PLAYING';
    setLcd(statusLine, item.name);
    showLivePill(false);
    setTransportState('playing');
    startTimer();

    nuiFetch('playStation', { url: item.url, volume });
    refreshActiveStyling();
    renderSaved();
}

function nextTrack() { if (playlist.length) playPlaylistItem(playlistIndex + 1); }
function prevTrack() { if (playlist.length) playPlaylistItem(playlistIndex - 1); }

// ── Sync active-row / TUNED styling ──────────────────────────────────────
function refreshActiveStyling() {
    document.querySelectorAll('.station-row').forEach(row => {
        let active = false;
        if (currentUrl !== '') {
            if (row.dataset.url) {
                active = row.dataset.url === currentUrl;
            } else if (row.dataset.stationName) {
                // multi-url preset: match by station name
                active = row.dataset.stationName === currentName;
            }
        }
        row.classList.toggle('active-row', active);
        const btn = row.querySelector('.tune-btn');
        if (btn) {
            btn.classList.toggle('tuned', active);
            if (!btn.querySelector('i')) btn.textContent = active ? 'TUNED' : 'TUNE';
        }
    });
}

// ── Saved tracks (localStorage) ───────────────────────────────────────────
function loadSaved() {
    try { return JSON.parse(localStorage.getItem(SAVE_KEY)) || []; }
    catch { return []; }
}

function writeToStorage(arr) {
    localStorage.setItem(SAVE_KEY, JSON.stringify(arr));
}

function renderSaved() {
    const list   = document.getElementById('savedList');
    const tracks = loadSaved();
    const badge  = document.getElementById('savedCount');

    badge.textContent = tracks.length > 0 ? String(tracks.length) : '';
    list.innerHTML = '';

    if (!tracks.length) {
        list.innerHTML = '<div class="empty-msg">No saved stations</div>';
        return;
    }

    tracks.forEach((t, i) => {
        const isActive = t.url === currentUrl && currentUrl !== '';
        const row      = document.createElement('div');
        row.className   = 'station-row' + (isActive ? ' active-row' : '');
        row.dataset.url = t.url;

        const info = document.createElement('div');
        info.className = 'station-info';
        info.innerHTML = `<div class="station-name">${escapeHtml(t.name)}</div>
                          <div class="station-sub">SAVED STATION</div>`;

        const tuneBtn = document.createElement('button');
        tuneBtn.className   = 'tune-btn' + (isActive ? ' tuned' : '');
        tuneBtn.textContent = isActive ? 'TUNED' : 'TUNE';
        tuneBtn.addEventListener('click', () => {
            document.getElementById('customUrl').value = t.url;
            const allTracks = loadSaved();
            playlist = allTracks.map(s => ({ url: s.url, name: s.name, ctx: '' }));
            const idx = allTracks.findIndex(s => s.url === t.url);
            playPlaylistItem(idx >= 0 ? idx : 0);
        });

        const delBtn = document.createElement('button');
        delBtn.className = 'del-btn';
        delBtn.innerHTML = '<i class="fas fa-trash"></i>';
        delBtn.title     = 'Remove';
        delBtn.addEventListener('click', e => {
            e.stopPropagation();
            const arr = loadSaved();
            arr.splice(i, 1);
            writeToStorage(arr);
            renderSaved();
        });

        row.appendChild(info);
        row.appendChild(tuneBtn);
        row.appendChild(delBtn);
        list.appendChild(row);
    });
}

// ── Live station rows ─────────────────────────────────────────────────────
function buildLiveList(stations) {
    const list = document.getElementById('liveList');
    list.innerHTML = '';

    if (!stations || stations.length === 0) {
        list.innerHTML = '<div class="empty-msg">No mixers on air</div>';
        return;
    }

    stations.sort((a, b) => a.name.localeCompare(b.name));

    stations.forEach(station => {
        const isActive = station.url === currentUrl && currentUrl !== '';
        const row      = document.createElement('div');
        row.className   = 'station-row' + (isActive ? ' active-row' : '');
        row.dataset.url = station.url;

        const info = document.createElement('div');
        info.className = 'station-info';
        info.innerHTML = `<div class="station-name">${escapeHtml(station.name)}</div>
                          <div class="station-sub">${station.title ? escapeHtml(station.title) + ' \u2022 ' : ''}LIVE</div>`;

        const btn = document.createElement('button');
        btn.className   = 'tune-btn' + (isActive ? ' tuned' : '');
        btn.textContent = isActive ? 'TUNED' : 'TUNE';
        btn.addEventListener('click', () => {
            // Leave previous live station mic channel if switching
            if (currentLiveMixerName && currentLiveMixerName !== station.name) {
                nuiFetch('leaveLiveStation', { mixerName: currentLiveMixerName });
            }
            currentLiveMixerName = station.name;
            nuiFetch('tuneLiveStation', { mixerName: station.name });
            tuneIn(station.url, station.name, true, station.title || null, station.elapsed);
        });

        row.appendChild(info);
        row.appendChild(btn);
        list.appendChild(row);
    });
}

// ── Preset rows ───────────────────────────────────────────────────────────
function buildPresets(presets) {
    if (!presets || presets.length === 0) return;
    document.getElementById('presetsSection').style.display = 'block';
    const list = document.getElementById('presetList');
    list.innerHTML = '';

    presets.forEach(preset => {
        const isMulti  = Array.isArray(preset.urls) && preset.urls.length > 0;
        const isActive  = isMulti
            ? (currentName === preset.name && currentUrl !== '')
            : (preset.url === currentUrl && currentUrl !== '');
        const trackCount = isMulti ? preset.urls.length : null;

        const row = document.createElement('div');
        row.className = 'station-row' + (isActive ? ' active-row' : '');
        if (isMulti) {
            row.dataset.stationName = preset.name;
        } else {
            row.dataset.url = preset.url;
        }

        const info = document.createElement('div');
        info.className = 'station-info';
        info.innerHTML = `<div class="station-name">${escapeHtml(preset.name)}</div>
                          <div class="station-sub">PRESET${trackCount ? ' &bull; ' + trackCount + ' TRACKS' : ''}</div>`;

        const btn = document.createElement('button');
        btn.className   = 'tune-btn' + (isActive ? ' tuned' : '');
        btn.textContent = isActive ? 'TUNED' : 'TUNE';
        btn.addEventListener('click', () => {
            if (isMulti) {
                playlist = preset.urls.map(u => ({
                    url:  u,
                    name: nameFromUrl(u) || preset.name,
                    ctx:  preset.name,
                }));
                playPlaylistItem(Math.floor(Math.random() * playlist.length));
            } else {
                playlist = [];
                playlistIndex = -1;
                tuneIn(preset.url, preset.name, false);
            }
        });

        row.appendChild(info);
        row.appendChild(btn);
        list.appendChild(row);
    });
}

// ── Saved stations quick-access dropdown ────────────────────────────────
function renderSavedDropdown() {
    const drop   = document.getElementById('savedDropdown');
    const tracks = loadSaved();
    drop.innerHTML = '';
    if (!tracks.length) {
        drop.innerHTML = '<div class="drop-empty">NO SAVED STATIONS</div>';
        return;
    }
    tracks.forEach(t => {
        const item = document.createElement('div');
        item.className = 'drop-item';
        item.innerHTML = `<i class="fas fa-music" style="font-size:9px;opacity:.5;flex-shrink:0"></i> <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(t.name)}</span>`;
        item.addEventListener('click', () => {
            document.getElementById('customUrl').value = t.url;
            closeSavedDropdown();
            const allTracks = loadSaved();
            playlist = allTracks.map(s => ({ url: s.url, name: s.name, ctx: '' }));
            const idx = allTracks.findIndex(s => s.url === t.url);
            playPlaylistItem(idx >= 0 ? idx : 0);
        });
        drop.appendChild(item);
    });
}

function openSavedDropdown() {
    renderSavedDropdown();
    document.getElementById('savedDropdown').classList.add('open');
    document.getElementById('savedDropBtn').classList.add('active');
    closeSaveForm();
}

function closeSavedDropdown() {
    const drop = document.getElementById('savedDropdown');
    if (drop) drop.classList.remove('open');
    const btn = document.getElementById('savedDropBtn');
    if (btn) btn.classList.remove('active');
}

function toggleSavedDropdown() {
    const drop = document.getElementById('savedDropdown');
    if (drop.classList.contains('open')) closeSavedDropdown();
    else openSavedDropdown();
}

// ── Save form ─────────────────────────────────────────────────────────────
function openSaveForm() {
    closeSavedDropdown();
    const url = document.getElementById('customUrl').value.trim();
    if (url) {
        const parsed = nameFromUrl(url);
        if (parsed) {
            document.getElementById('saveName').value = parsed;
        } else {
            try {
                const parts = new URL(url).pathname.split('/').filter(Boolean);
                const last  = parts[parts.length - 1] || '';
                document.getElementById('saveName').value =
                    decodeURIComponent(last.replace(/\.[^.]+$/, '').replace(/[_-]/g, ' ')) || '';
            } catch { /* ignore */ }
        }
    }
    document.getElementById('saveForm').classList.add('open');
    document.getElementById('saveName').focus();
}

function closeSaveForm() {
    document.getElementById('saveForm').classList.remove('open');
    document.getElementById('saveName').value = '';
}

function confirmSave() {
    const url  = document.getElementById('customUrl').value.trim();
    const name = document.getElementById('saveName').value.trim();
    if (!url || !name) return;

    const arr = loadSaved();
    if (!arr.find(t => t.url === url)) {
        arr.push({ name, url });
        writeToStorage(arr);
        renderSaved();
    }
    closeSaveForm();
}

// ── Open / Close ──────────────────────────────────────────────────────────
function openMenu(data) {
    volume = data.defaultVol ?? 0.5;
    document.getElementById('volSlider').value = volume;
    document.getElementById('volVal').textContent = Math.round(volume * 100) + '%';

    // Restore LCD to match current audio state (audio persists while UI is closed)
    if (playState === 'stopped') {
        setLcd('STANDBY', '--- NO SIGNAL ---');
        showLivePill(false);
    }
    setTransportState(playState);

    renderSaved();
    if (data.presets) buildPresets(data.presets);

    document.getElementById('radioWrap').classList.add('show');
    nuiFetch('getLiveStations', {});
}

function closeMenu() {
    document.getElementById('radioWrap').classList.remove('show');
    document.getElementById('huPanel').classList.remove('open');
    document.getElementById('expandBtn').classList.remove('panel-open');
    closeSaveForm();
    closeSavedDropdown();
}

// ── Event bindings ────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {

    // Header / HU controls
    document.getElementById('closeBtn').addEventListener('click', () => {
        closeMenu();
        nuiFetch('close', {});
    });

    document.getElementById('expandBtn').addEventListener('click', () => {
        const panel = document.getElementById('huPanel');
        const btn   = document.getElementById('expandBtn');
        const open  = panel.classList.toggle('open');
        btn.classList.toggle('panel-open', open);
    });

    // Transport
    document.getElementById('playBtn').addEventListener('click', () => {
        if (playState === 'paused') {
            resume();
        } else if (playState === 'stopped') {
            if (playlist.length && playlistIndex >= 0) {
                // Restart current playlist item
                playPlaylistItem(playlistIndex);
            } else {
                const url  = currentUrl || document.getElementById('customUrl').value.trim();
                const name = currentUrl ? currentName : (nameFromUrl(url) || 'Custom Stream');
                if (url) tuneIn(url, name, isLive && !!currentUrl);
            }
        }
        // Already playing → no-op
    });

    document.getElementById('pauseBtn').addEventListener('click', () => {
        if (playState === 'playing') pause();
        else if (playState === 'paused') resume(); // toggle
    });

    document.getElementById('stopBtn').addEventListener('click', stop);
    document.getElementById('prevBtn').addEventListener('click', prevTrack);
    document.getElementById('nextBtn').addEventListener('click', nextTrack);

    // Volume
    document.getElementById('volSlider').addEventListener('input', e => {
        volume = parseFloat(e.target.value);
        document.getElementById('volVal').textContent = Math.round(volume * 100) + '%';
        if (playState !== 'stopped') nuiFetch('setVolume', { volume });
    });

    // URL / Tune In
    document.getElementById('tuneCustomBtn').addEventListener('click', () => {
        const url = document.getElementById('customUrl').value.trim();
        if (!url) return;
        playlist      = [];
        playlistIndex = -1;
        tuneIn(url, nameFromUrl(url) || 'Custom Stream', false);
    });

    document.getElementById('customUrl').addEventListener('keydown', e => {
        if (e.key === 'Enter') document.getElementById('tuneCustomBtn').click();
    });

    // F key: exit vehicle AND close radio in one press (Lua tasks the ped to leave)
    // Escape: just close the radio
    document.addEventListener('keydown', e => {
        if (e.target.tagName === 'INPUT') return;
        if (e.key === 'f' || e.key === 'F') {
            nuiFetch('exitVehicleAndClose', {});
        } else if (e.key === 'Escape') {
            closeMenu();
            nuiFetch('close', {});
        }
    });

    // Saved stations dropdown
    document.getElementById('savedDropBtn').addEventListener('click', toggleSavedDropdown);
    document.addEventListener('click', e => {
        if (!e.target.closest('#savedDropBtn') && !e.target.closest('#savedDropdown')) {
            closeSavedDropdown();
        }
    });

    // Save form
    document.getElementById('saveUrlBtn').addEventListener('click', openSaveForm);
    document.getElementById('confirmSave').addEventListener('click', confirmSave);
    document.getElementById('cancelSave').addEventListener('click', closeSaveForm);
    document.getElementById('saveName').addEventListener('keydown', e => {
        if (e.key === 'Enter') confirmSave();
        if (e.key === 'Escape') closeSaveForm();
    });

    // Refresh live stations
    document.getElementById('refreshBtn').addEventListener('click', () => {
        nuiFetch('getLiveStations', {});
    });
});

// ── NUI messages from Lua ─────────────────────────────────────────────────
window.addEventListener('message', e => {
    const { action, ...data } = e.data;
    if      (action === 'open')               openMenu(data);
    else if (action === 'close')              closeMenu();
    else if (action === 'updateLiveStations') buildLiveList(data.stations);
    else if (action === 'trackEnded') {
        if (playlist.length && playState !== 'stopped') {
            nextTrack();
        } else if (isLive && playState === 'playing') {
            // Live DJ station track ended — immediately poll for the next
            // track in case the DJ's queue has already advanced.
            nuiFetch('getLiveStations', {});
        }
    }
    else if (action === 'autoTuneLiveStation' && isLive && currentLiveMixerName === data.mixerName) {
        // DJ's queue moved to a new track — switch audio seamlessly.
        tuneIn(data.url, data.name, true, data.title || null, data.elapsed || 0);
    }
    else if (action === 'micOnAir') {
        // Lua sends action='micOnAir' for both active=true and active=false.
        // The dead 'micOffAir' branch was never reachable — merged here.
        if (data.mixerName === currentLiveMixerName) {
            if (data.active) {
                document.getElementById('voicePill').classList.add('show');
                setLcd('\u25cf ' + currentName + ' \u2022 LIVE', currentDisplayName);
            } else {
                document.getElementById('voicePill').classList.remove('show');
                if (playState === 'playing' && isLive) setLcd('\u25cf ' + currentName + ' \u2022 LIVE', currentDisplayName);
            }
        }
    }
});
