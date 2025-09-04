(() => {
  const $ = (sel) => document.querySelector(sel);
  const logEl = $('#log');
  const videoEl = $('#video');
  const endpointEl = $('#endpoint');
  const connectBtn = $('#connect');
  const disconnectBtn = $('#disconnect');
  const refreshBtn = document.querySelector('#refresh-sources');
  const sourcesSel = document.querySelector('#sources');
  const fpsEl = document.querySelector('#fps-overlay');

  /** @type {RTCPeerConnection | null} */
  let pc = null;
  /** @type {string | null} */
  let resourceURL = null; // WHEP session resource for cleanup
  let stopFps = null; // stopper for FPS meter
  /** @type {Record<string, {id:string,name:string,url?:string,whepEndpoint:string}>} */
  let ndiMounts = {}; // discovered per-source mounts (id -> mount)

  function log(msg, obj) {
    const time = new Date().toISOString().split('T')[1].replace('Z', '');
    const line = `[${time}] ${msg}`;
    if (obj !== undefined) {
      logEl.textContent += line + '\n' + JSON.stringify(obj, null, 2) + '\n';
    } else {
      logEl.textContent += line + '\n';
    }
    logEl.scrollTop = logEl.scrollHeight;
    // Also helpful to see in devtools
    // eslint-disable-next-line no-console
    console.log(line, obj ?? '');
  }

  async function waitForIceGatheringComplete(pc) {
    if (pc.iceGatheringState === 'complete') return;
    await new Promise((resolve) => {
      const check = () => {
        if (pc.iceGatheringState === 'complete') {
          pc.removeEventListener('icegatheringstatechange', check);
          resolve();
        }
      };
      pc.addEventListener('icegatheringstatechange', check);
      // Fallback timeout in case some implementations don't fire the event
      setTimeout(resolve, 2000);
    });
  }

  function ensurePeerConnection() {
    if (pc) return pc;
    pc = new RTCPeerConnection({
      // If your WHEP server advertises ICE servers via Link headers,
      // you can fetch and parse them to put here. For MVP, rely on defaults.
    });

    // Remote media handling
    const inbound = new MediaStream();
    videoEl.srcObject = inbound;
    pc.addEventListener('track', (ev) => {
      if (ev.streams && ev.streams[0]) {
        videoEl.srcObject = ev.streams[0];
      } else {
        inbound.addTrack(ev.track);
      }
      // Try to play when tracks arrive
      videoEl.play().catch(() => {});
    });

    pc.addEventListener('connectionstatechange', () => {
      log(`pc.connectionState=${pc.connectionState}`);
    });
    pc.addEventListener('iceconnectionstatechange', () => {
      log(`pc.iceConnectionState=${pc.iceConnectionState}`);
    });
    pc.addEventListener('signalingstatechange', () => {
      log(`pc.signalingState=${pc.signalingState}`);
    });

    // Receive-only transceivers for audio and video
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.addTransceiver('audio', { direction: 'recvonly' });

    return pc;
  }

  function setFpsText(txt) {
    if (fpsEl) fpsEl.textContent = `FPS: ${txt}`;
  }

  function startFpsMeter() {
    // Stop previous meter if any
    if (stopFps) { try { stopFps(); } catch {} stopFps = null; }
    setFpsText('--');

    const v = videoEl;
    if (!v) return;

    if (typeof v.requestVideoFrameCallback === 'function') {
      const times = [];
      let handle = null;
      const onFrame = (now /* DOMHighResTimeStamp */) => {
        // keep last 1s of frame timestamps
        times.push(now);
        const cutoff = now - 1000;
        while (times.length && times[0] < cutoff) times.shift();
        if (fpsEl) setFpsText(times.length.toString());
        handle = v.requestVideoFrameCallback(onFrame);
      };
      handle = v.requestVideoFrameCallback(onFrame);
      stopFps = () => { try { v.cancelVideoFrameCallback(handle); } catch {} setFpsText('--'); };
      return;
    }

    // Fallback using playback quality counters
    let last = { frames: 0, time: performance.now() };
    const tick = () => {
      const q = v.getVideoPlaybackQuality?.();
      const total = (q && typeof q.totalVideoFrames === 'number')
        ? q.totalVideoFrames
        : (v.webkitDecodedFrameCount || 0);
      const now = performance.now();
      const dt = Math.max(1, now - last.time);
      const df = Math.max(0, total - last.frames);
      const fps = Math.round((df * 1000) / dt);
      setFpsText(String(fps));
      last = { frames: total, time: now };
    };
    const id = setInterval(tick, 1000);
    stopFps = () => { clearInterval(id); setFpsText('--'); };
  }

  function computeBaseOrigin() {
    try {
      const u = new URL((endpointEl.value || '').trim());
      return u.origin;
    } catch (_) {
      // Fall back to a sensible default if the endpoint is malformed
      return 'http://localhost:8000';
    }
  }

  async function fetchSources() {
    const origin = computeBaseOrigin();
    const url = `${origin}/ndi/sources`;
    log(`Fetching NDI sources/mounts from ${url}`);
    try {
      const resp = await fetch(url, { headers: { 'Accept': 'application/json' } });
      if (!resp.ok) throw new Error(`${resp.status} ${resp.statusText}`);
      const data = await resp.json();
      const mounts = Array.isArray(data?.mounts) ? data.mounts : [];
      ndiMounts = {};
      for (const m of mounts) {
        if (m && m.id && m.whepEndpoint) {
          ndiMounts[m.id] = { id: m.id, name: m.name || m.id, url: m.url, whepEndpoint: m.whepEndpoint };
        }
      }
      populateMounts(Object.values(ndiMounts));
      if (mounts.length) {
        log(`Loaded ${mounts.length} mounts (per-source WHEP).`);
      } else {
        // Legacy fallback info (no mounts) - we still support global /whep without selection
        const legacyCount = Array.isArray(data?.sources) ? data.sources.length : 0;
        if (legacyCount) {
          log(`No mounts provided; legacy sources list size=${legacyCount}. Will use global /whep endpoint only.`);
        } else {
          log('No mounts or legacy sources available.');
        }
      }
    } catch (err) {
      log('Failed to fetch discovery', { message: err.message });
      ndiMounts = {};
      populateMounts([]);
    }
  }

  function populateMounts(mountList) {
    if (!sourcesSel) return;
    sourcesSel.innerHTML = '';
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = mountList.length ? 'None (use global /whep)' : 'No per-source mounts';
    sourcesSel.appendChild(noneOpt);
    for (const m of mountList) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.name || m.id;
      opt.title = m.url || m.whepEndpoint;
      sourcesSel.appendChild(opt);
    }
  }

  function buildAbsoluteUrl(pathOrUrl) {
    // Returns absolute URL; if input already absolute, return as-is.
    try {
      const u = new URL(pathOrUrl);
      return u.toString();
    } catch (_) {
      if (pathOrUrl.startsWith('/')) return computeBaseOrigin() + pathOrUrl;
      return computeBaseOrigin() + '/' + pathOrUrl.replace(/^\/+/, '');
    }
  }

  async function startWhepSession(endpoint) {
    if (pc) {
      log('Closing existing session before starting a new one.');
      await stopWhepSession();
    }

    const peer = ensurePeerConnection();
    log('Creating offer...');
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    log('Gathering ICE (non-trickle)...');
    await waitForIceGatheringComplete(peer);

    const sdp = peer.localDescription?.sdp || '';
    log('Posting SDP offer to WHEP endpoint.');

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/sdp',
        'Accept': 'application/sdp'
      },
      body: sdp
    });

    if (!(resp.ok || resp.status === 201)) {
      const text = await resp.text().catch(() => '');
      throw new Error(`WHEP POST failed: ${resp.status} ${resp.statusText} ${text}`);
    }

    const answerSdp = await resp.text();
    resourceURL = resp.headers.get('location') || resp.headers.get('Location');
    if (resourceURL) {
      // Ensure absolute for cleanup fetch
      resourceURL = buildAbsoluteUrl(resourceURL);
      log(`WHEP resource: ${resourceURL}`);
    }

    log('Applying remote SDP answer.');
    await peer.setRemoteDescription({ type: 'answer', sdp: answerSdp });

    // Attempt autoplay (video is muted to satisfy policies)
    await videoEl.play().catch(() => {
      log('Autoplay blocked; click video or press play.');
    });

    connectBtn.disabled = true;
    disconnectBtn.disabled = false;
    endpointEl.disabled = true;
    log('WHEP session established.');
    // Start FPS meter once connected
    startFpsMeter();
  }

  async function stopWhepSession() {
    disconnectBtn.disabled = true;

    try {
      if (resourceURL) {
        log('Sending WHEP DELETE to end session.');
        await fetch(resourceURL, { method: 'DELETE' }).catch(() => {});
      }
    } finally {
      resourceURL = null;
    }

    if (pc) {
      try { pc.getSenders().forEach((s) => s.track && s.track.stop()); } catch {}
      try { pc.getReceivers().forEach((r) => r.track && r.track.stop()); } catch {}
      try { pc.close(); } catch {}
      pc = null;
    }

    if (videoEl.srcObject) {
      try { (videoEl.srcObject.getTracks?.() || []).forEach((t) => t.stop()); } catch {}
      videoEl.srcObject = null;
    }

    if (stopFps) { try { stopFps(); } catch {} stopFps = null; }

    connectBtn.disabled = false;
    endpointEl.disabled = false;
    log('WHEP session closed.');
  }

  connectBtn.addEventListener('click', () => {
    const selectedId = sourcesSel?.value || '';
    const userEndpoint = (endpointEl.value || '').trim();
    if (!userEndpoint) return;
    (async () => {
      let endpointToUse = userEndpoint; // default: global /whep (legacy)
      if (selectedId) {
        const m = ndiMounts[selectedId];
        if (!m) {
          log('Selected mount no longer exists; refreshing discovery.');
          await fetchSources();
          return;
        }
        // Prefer server-provided whepEndpoint
        if (/^https?:/i.test(m.whepEndpoint)) {
          endpointToUse = m.whepEndpoint;
        } else {
          // Combine with origin from userEndpoint
            const origin = computeBaseOrigin();
            endpointToUse = origin + m.whepEndpoint;
        }
        log(`Using per-source WHEP endpoint: ${endpointToUse}`);
      } else {
        log('No mount selected; using global WHEP endpoint.');
      }
  // Reflect the actual endpoint used in the address bar for clarity
  try { endpointEl.value = endpointToUse; } catch {}
      await startWhepSession(endpointToUse);
    })().catch((err) => {
      log('Error starting WHEP session', { message: err.message });
      connectBtn.disabled = false;
      disconnectBtn.disabled = true;
      endpointEl.disabled = false;
    });
  });

  disconnectBtn.addEventListener('click', () => {
    stopWhepSession().catch(() => {});
  });

  window.addEventListener('beforeunload', () => {
    // Fire and forget cleanup
    try { if (resourceURL) fetch(resourceURL, { method: 'DELETE' }); } catch {}
    try { if (pc) pc.close(); } catch {}
    try { if (stopFps) stopFps(); } catch {}
  });

  // Optional: auto-connect on load to the default endpoint
  // startWhepSession(endpointEl.value).catch(() => {});

  // Initial sources load and interactions
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      fetchSources().catch(() => {});
    });
  }
  if (endpointEl) {
    endpointEl.addEventListener('change', () => {
      fetchSources().catch(() => {});
    });
  }
  // Load once on startup
  fetchSources().catch(() => {});
})();
