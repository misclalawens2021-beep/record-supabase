(function(){
  "use strict";

  // ============================================================
  // Configuration Supabase — à renseigner avec TES valeurs
  // (Supabase > Project Settings > API)
  // ============================================================
  const SUPABASE_URL = "https://TON-PROJET.supabase.co";
  const SUPABASE_ANON_KEY = "TA-CLE-ANON-PUBLIQUE";
  const BUCKET = "recordings";
  const TABLE = "recordings";

  const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  // ---------- Contrôle d'accès Admin ----------
  // ?admin=true affiche l'écran de connexion. Le vrai statut admin ne devient
  // vrai qu'après une connexion Supabase réussie (auth.role() = 'authenticated'
  // côté base — c'est ça qui protège réellement les écritures, pas l'URL).
  const wantsAdmin = new URLSearchParams(window.location.search).has('admin');
  let isAdmin = false;

  // ---------- State ----------
  let recordings = [];
  let currentId = null;
  let audioEl = new Audio();
  let audioCtx = null, analyser = null, sourceNode = null, vuAnimFrame = null;

  const el = (id) => document.getElementById(id);
  const tapeList = el("tapeList");
  const dropzone = el("dropzone");
  const fileInput = el("fileInput");
  const searchInput = el("searchInput");
  const sortSelect = el("sortSelect");
  const nowPlaying = el("nowPlaying");
  const npName = el("npName");
  const npSeek = el("npSeek");
  const npCurrent = el("npCurrent");
  const npDuration = el("npDuration");
  const toastEl = el("toast");
  const reelIcon = el("reelIcon");
  const loginGate = el("loginGate");

  function showToast(msg){
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    setTimeout(() => toastEl.classList.remove("show"), 2200);
  }

  function formatTime(sec){
    if(!isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return m + ":" + String(s).padStart(2, "0");
  }
  function formatSize(bytes){
    if(bytes < 1024*1024) return (bytes/1024).toFixed(0) + " Ko";
    return (bytes/(1024*1024)).toFixed(1) + " Mo";
  }
  function formatDate(iso){
    const d = new Date(iso);
    return d.toLocaleDateString("fr-FR", { day:"2-digit", month:"short", year:"numeric" }) +
           " · " + d.toLocaleTimeString("fr-FR", { hour:"2-digit", minute:"2-digit" });
  }
  function escapeHtml(str){
    const d = document.createElement("div");
    d.textContent = str;
    return d.innerHTML;
  }
  function playIcon(){ return `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`; }
  function pauseIcon(){ return `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/></svg>`; }
  function downloadIcon(){ return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 4v11m0 0l-4-4m4 4l4-4" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" stroke-linecap="round"/></svg>`; }
  function trashIcon(){ return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M9 7V4h6v3M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13" stroke-linecap="round" stroke-linejoin="round"/></svg>`; }

  // ---------- Waveform ----------
  async function extractPeaks(arrayBuffer){
    try{
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
      const raw = audioBuffer.getChannelData(0);
      const samples = 40;
      const blockSize = Math.floor(raw.length / samples);
      const peaks = [];
      for(let i=0; i<samples; i++){
        let max = 0;
        const start = i*blockSize;
        for(let j=0; j<blockSize; j++){
          const v = Math.abs(raw[start+j] || 0);
          if(v > max) max = v;
        }
        peaks.push(max);
      }
      const duration = audioBuffer.duration;
      ctx.close();
      return { peaks, duration };
    }catch(err){
      return { peaks: new Array(40).fill(0.3), duration: 0 };
    }
  }
  function drawWaveform(canvas, peaks, active){
    if(!peaks || peaks.length === 0) peaks = new Array(40).fill(0.3);
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0,0,w,h);
    const barW = w / peaks.length;
    ctx.fillStyle = active ? "#E8A33D" : "#5A606B";
    peaks.forEach((p, i) => {
      const barH = Math.max(2, p * h);
      ctx.fillRect(i*barW, (h-barH)/2, Math.max(1, barW-1.2), barH);
    });
  }

  // ---------- Rendering ----------
  function render(){
    const query = searchInput.value.trim().toLowerCase();
    const sortMode = sortSelect.value;

    let list = recordings.filter(r => r.name.toLowerCase().includes(query));
    list.sort((a,b) => {
      if(sortMode === "date-desc") return new Date(b.created_at) - new Date(a.created_at);
      if(sortMode === "date-asc") return new Date(a.created_at) - new Date(b.created_at);
      if(sortMode === "name-asc") return a.name.localeCompare(b.name);
      if(sortMode === "name-desc") return b.name.localeCompare(a.name);
      return 0;
    });

    el("countStat").textContent = recordings.length + (recordings.length > 1 ? " enregistrements" : " enregistrement");
    const totalBytes = recordings.reduce((s,r) => s + (r.size || 0), 0);
    el("sizeStat").textContent = formatSize(totalBytes);

    tapeList.innerHTML = "";

    if(recordings.length === 0){
      tapeList.innerHTML = `<div class="empty-state">
        <strong>Aucun enregistrement pour l'instant</strong>
        ${isAdmin ? "Dépose un fichier audio ci-dessus pour commencer." : "Revenez plus tard !"}
      </div>`;
      return;
    }
    if(list.length === 0){
      tapeList.innerHTML = `<div class="empty-state">Aucun résultat pour « ${escapeHtml(query)} ».</div>`;
      return;
    }

    list.forEach(rec => {
      const row = document.createElement("div");
      row.className = "tape-row" + (rec.id === currentId ? " playing" : "");
      row.dataset.id = rec.id;

      const deleteButton = isAdmin
        ? `<button class="icon-btn danger del-btn" aria-label="Supprimer" title="Supprimer">${trashIcon()}</button>`
        : '';

      row.innerHTML = `
        <button class="play-btn" aria-label="Lecture">
          ${rec.id === currentId && !audioEl.paused ? pauseIcon() : playIcon()}
        </button>
        <div class="tape-info">
          <input class="tape-name" value="${escapeHtml(rec.name)}" ${!isAdmin ? 'readonly' : ''} spellcheck="false" style="${!isAdmin ? 'cursor:default;' : ''}">
          <div class="tape-meta">${formatDate(rec.created_at)} · ${formatSize(rec.size)}</div>
        </div>
        <canvas class="waveform" width="90" height="30"></canvas>
        <div class="tape-duration">${rec.duration ? formatTime(rec.duration) : "--:--"}</div>
        <div class="tape-actions">
          <button class="icon-btn dl-btn" aria-label="Télécharger" title="Télécharger">${downloadIcon()}</button>
          ${deleteButton}
        </div>
        ${(rec.position > 3 && rec.duration && rec.position < rec.duration - 2) ? `<div class="tape-progress-fill" style="width:${(rec.position/rec.duration*100).toFixed(1)}%"></div>` : ""}
      `;

      const canvas = row.querySelector(".waveform");
      drawWaveform(canvas, rec.peaks, rec.id === currentId);

      row.querySelector(".play-btn").addEventListener("click", () => togglePlay(rec.id));
      row.querySelector(".dl-btn").addEventListener("click", () => downloadRecording(rec.id));

      if(isAdmin){
        const nameInput = row.querySelector(".tape-name");
        nameInput.addEventListener("blur", () => renameRecording(rec.id, nameInput.value));
        nameInput.addEventListener("keydown", (e) => { if(e.key === "Enter") nameInput.blur(); });
        row.querySelector(".del-btn").addEventListener("click", () => deleteRecordingConfirm(rec.id));
      }

      tapeList.appendChild(row);
    });
  }

  function publicUrl(path){
    return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  }

  // ---------- Actions (admin uniquement — protégées aussi par les policies RLS côté serveur) ----------
  async function renameRecording(id, newName){
    if(!isAdmin) return;
    const rec = recordings.find(r => r.id === id);
    if(!rec) return;
    newName = newName.trim() || rec.name;
    if(newName === rec.name){ render(); return; }
    const { error } = await supabase.from(TABLE).update({ name: newName }).eq('id', id);
    if(error){ showToast("Échec du renommage : " + error.message); render(); return; }
    rec.name = newName;
    if(id === currentId) npName.textContent = newName;
    render();
  }

  async function deleteRecordingConfirm(id){
    if(!isAdmin) return;
    const rec = recordings.find(r => r.id === id);
    if(!rec) return;
    if(!confirm(`Supprimer « ${rec.name} » ? Cette action est définitive.`)) return;
    if(id === currentId) stopPlayback();

    const { error: storageErr } = await supabase.storage.from(BUCKET).remove([rec.storage_path]);
    if(storageErr){ showToast("Échec de la suppression du fichier : " + storageErr.message); return; }
    const { error: dbErr } = await supabase.from(TABLE).delete().eq('id', id);
    if(dbErr){ showToast("Échec de la suppression : " + dbErr.message); return; }

    recordings = recordings.filter(r => r.id !== id);
    render();
    showToast("Enregistrement supprimé");
  }

  function downloadRecording(id){
    const rec = recordings.find(r => r.id === id);
    if(!rec) return;
    const a = document.createElement("a");
    a.href = publicUrl(rec.storage_path);
    const ext = (rec.mime && rec.mime.split("/")[1]) || "audio";
    a.download = rec.name.includes(".") ? rec.name : `${rec.name}.${ext}`;
    a.click();
  }

  // ---------- Playback ----------
  function togglePlay(id){
    if(currentId === id && !audioEl.paused){
      audioEl.pause();
      render();
      return;
    }
    if(currentId !== id){ playRecording(id); }
    else { audioEl.play(); render(); }
  }

  function setupAnalyser(){
    if(audioCtx) return;
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    sourceNode = audioCtx.createMediaElementSource(audioEl);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 64;
    sourceNode.connect(analyser);
    analyser.connect(audioCtx.destination);
  }

  function playRecording(id){
    const rec = recordings.find(r => r.id === id);
    if(!rec) return;
    const hasProgress = rec.position && rec.position > 3 && rec.duration && rec.position < rec.duration - 2;
    if(hasProgress){ openResumeModal(rec); return; }
    startPlaybackAt(rec, 0);
  }

  function startPlaybackAt(rec, startAt){
    stopPlayback(false);
    currentId = rec.id;
    audioEl.src = publicUrl(rec.storage_path);
    const onLoaded = () => {
      audioEl.currentTime = startAt || 0;
      audioEl.removeEventListener("loadedmetadata", onLoaded);
    };
    audioEl.addEventListener("loadedmetadata", onLoaded);
    audioEl.play().catch(() => showToast("Impossible de lancer la lecture"));
    try{ setupAnalyser(); if(audioCtx.state === "suspended") audioCtx.resume(); }catch(e){}

    nowPlaying.hidden = false;
    npName.textContent = rec.name;
    reelIcon.classList.add("spinning");
    render();
    startVuLoop();
  }

  function stopPlayback(hideBar = true){
    if(currentId) savePosition(currentId, audioEl.currentTime, true);
    audioEl.pause();
    audioEl.currentTime = 0;
    reelIcon.classList.remove("spinning");
    if(vuAnimFrame) cancelAnimationFrame(vuAnimFrame);
    if(hideBar){ nowPlaying.hidden = true; currentId = null; }
    render();
  }

  // ---------- Reprendre / recommencer ----------
  let pendingResumeRec = null;
  const resumeModal = el("resumeModal");

  function openResumeModal(rec){
    pendingResumeRec = rec;
    el("resumeName").textContent = rec.name;
    el("resumeTime").textContent = formatTime(rec.position);
    resumeModal.hidden = false;
  }
  function closeResumeModal(){ resumeModal.hidden = true; pendingResumeRec = null; }
  el("resumeBtn").addEventListener("click", () => {
    if(!pendingResumeRec) return;
    const rec = pendingResumeRec; closeResumeModal();
    startPlaybackAt(rec, rec.position);
  });
  el("restartBtn").addEventListener("click", () => {
    if(!pendingResumeRec) return;
    const rec = pendingResumeRec; closeResumeModal();
    startPlaybackAt(rec, 0);
  });
  el("resumeCancel").addEventListener("click", closeResumeModal);
  resumeModal.addEventListener("click", (e) => { if(e.target === resumeModal) closeResumeModal(); });

  // Sauvegarde de la position : ouverte à tous (admin ou non), via la fonction
  // SQL dédiée update_recording_position, qui ne touche qu'à cette colonne.
  let lastSaveTime = 0;
  function savePosition(id, time, force){
    const rec = recordings.find(r => r.id === id);
    if(!rec) return;
    const now = Date.now();
    if(!force && now - lastSaveTime < 2000) return;
    lastSaveTime = now;
    rec.position = time;
    supabase.rpc('update_recording_position', { p_id: id, p_position: time }).then(({ error }) => {
      if(error) console.warn("Sauvegarde de la position échouée :", error.message);
    });
  }

  audioEl.addEventListener("timeupdate", () => {
    if(!audioEl.duration) return;
    npSeek.value = (audioEl.currentTime / audioEl.duration) * 100;
    npCurrent.textContent = formatTime(audioEl.currentTime);
    npDuration.textContent = formatTime(audioEl.duration);
    if(currentId) savePosition(currentId, audioEl.currentTime, false);
  });
  audioEl.addEventListener("ended", () => {
    reelIcon.classList.remove("spinning");
    if(currentId) savePosition(currentId, 0, true);
    render();
  });
  audioEl.addEventListener("pause", () => {
    reelIcon.classList.remove("spinning");
    if(currentId) savePosition(currentId, audioEl.currentTime, true);
  });
  audioEl.addEventListener("play", () => reelIcon.classList.add("spinning"));
  window.addEventListener("beforeunload", () => {
    if(currentId) savePosition(currentId, audioEl.currentTime, true);
  });

  npSeek.addEventListener("input", () => {
    if(!audioEl.duration) return;
    audioEl.currentTime = (npSeek.value / 100) * audioEl.duration;
  });
  el("npClose").addEventListener("click", () => stopPlayback(true));

  function startVuLoop(){
    const canvas = el("vuMeter");
    const ctx = canvas.getContext("2d");
    const data = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
    function loop(){
      ctx.clearRect(0,0,canvas.width, canvas.height);
      if(analyser && !audioEl.paused){
        analyser.getByteFrequencyData(data);
        const bars = 8;
        const step = Math.floor(data.length / bars);
        for(let i=0;i<bars;i++){
          const v = data[i*step] / 255;
          const h = Math.max(2, v * canvas.height);
          ctx.fillStyle = i % 2 === 0 ? "#E8A33D" : "#5EC8B8";
          ctx.fillRect(i*(canvas.width/bars), canvas.height - h, (canvas.width/bars)-2, h);
        }
      }
      vuAnimFrame = requestAnimationFrame(loop);
    }
    loop();
  }

  // ---------- Upload (admin uniquement — bloqué aussi côté serveur par les policies) ----------
  async function handleFiles(fileList){
    if(!isAdmin) return;
    const files = Array.from(fileList).filter(f => f.type.startsWith("audio/") || /\.(mp3|wav|m4a|ogg|webm|aac|flac)$/i.test(f.name));
    if(files.length === 0){ showToast("Aucun fichier audio détecté"); return; }

    for(const file of files){
      const arrayBuffer = await file.arrayBuffer();
      const { peaks, duration } = await extractPeaks(arrayBuffer);

      const ext = (file.name.split(".").pop() || "audio").toLowerCase();
      const storagePath = `${crypto.randomUUID()}.${ext}`;

      const { error: uploadErr } = await supabase.storage.from(BUCKET).upload(storagePath, file, {
        contentType: file.type || "audio/mpeg"
      });
      if(uploadErr){ showToast("Échec de l'envoi de " + file.name + " : " + uploadErr.message); continue; }

      const { data: inserted, error: insertErr } = await supabase.from(TABLE).insert({
        name: file.name.replace(/\.[^/.]+$/, ""),
        storage_path: storagePath,
        mime: file.type || "audio/mpeg",
        size: file.size,
        duration,
        peaks,
        position: 0
      }).select().single();

      if(insertErr){
        showToast("Échec de l'enregistrement de " + file.name + " : " + insertErr.message);
        await supabase.storage.from(BUCKET).remove([storagePath]); // on annule le fichier orphelin
        continue;
      }
      recordings.push(inserted);
    }
    render();
    showToast(files.length > 1 ? `${files.length} enregistrements ajoutés` : "Enregistrement ajouté");
  }

  if(dropzone){
    fileInput.addEventListener("change", (e) => { handleFiles(e.target.files); fileInput.value = ""; });
    el("browseBtn").addEventListener("click", (e) => { e.stopPropagation(); fileInput.click(); });
    dropzone.addEventListener("click", () => fileInput.click());
    dropzone.addEventListener("keydown", (e) => { if(e.key === "Enter" || e.key === " ") fileInput.click(); });
    ["dragenter","dragover"].forEach(evt => dropzone.addEventListener(evt, (e) => {
      e.preventDefault(); dropzone.classList.add("drag-over");
    }));
    ["dragleave","drop"].forEach(evt => dropzone.addEventListener(evt, (e) => {
      e.preventDefault(); dropzone.classList.remove("drag-over");
    }));
    dropzone.addEventListener("drop", (e) => {
      if(e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
    });
  }

  searchInput.addEventListener("input", render);
  sortSelect.addEventListener("change", render);

  // ---------- Chargement des enregistrements (public, lecture seule côté RLS) ----------
  async function loadRecordings(){
    const { data, error } = await supabase.from(TABLE).select('*').order('created_at', { ascending: false });
    if(error){ showToast("Impossible de charger les enregistrements : " + error.message); recordings = []; }
    else { recordings = data; }
    render();
  }

  // ---------- Connexion admin ----------
  async function trySignIn(email, password){
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if(error){ el("loginError").textContent = "Connexion refusée : " + error.message; return; }
    location.reload(); // rechargement propre : réinitialise isAdmin, les listeners, etc.
  }

  if(wantsAdmin && loginGate){
    const form = el("loginForm");
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      trySignIn(el("loginEmail").value.trim(), el("loginPassword").value);
    });
    el("logoutBtn").addEventListener("click", async () => {
      await supabase.auth.signOut();
      location.reload();
    });
  }

  // ---------- Init ----------
  async function init(){
    if(wantsAdmin){
      const { data: { session } } = await supabase.auth.getSession();
      isAdmin = !!session;
      if(!isAdmin){
        loginGate.hidden = false;
      } else {
        loginGate.hidden = true;
        el("logoutBtn").hidden = false;
        if(dropzone) dropzone.hidden = false;
      }
    }

    await loadRecordings();
  }

  init();
})();
