const SERVERS_STORAGE_KEY = 'lan_drive_saved_servers_v1';
const REMOVED_DEFAULTS_KEY = 'lan_drive_removed_defaults_v1';
const ACTIVE_SERVER_KEY = 'lan_drive_active_server_v1';
const TOKENS_STORAGE_KEY = 'lan_drive_tokens_v1';

const state = {
  hubMode: false,
  activeServerUrl: '', // '' = same-origin laptop host, or 'https://<name>.shares.zrok.io' when operated from Vercel
  authenticated: false,
  serverName: 'LAN Drive',
  remoteUrl: null,
  zrokName: null,
  zrokState: 'disabled',
  lanUrls: [],
  quickAccess: [],
  drives: [],
  currentPath: '',
  parentPath: null,
  entries: [],
  searchQuery: '',
  searchTruncated: false,
  sort: 'name',
  order: 'asc',
  viewMode: localStorage.getItem('lan_drive_view_mode') || 'list',
  selected: new Set(),
  serverFilter: 'open',
  deferredInstallPrompt: null,
  activePreviewObjectUrl: null,
  thumbObjectUrls: [],
  thumbQueue: [],
  thumbInFlight: 0,
  thumbObserver: null,
  thumbRunId: 0,
  uploading: false,
};

const els = {
  loginView: document.getElementById('login-view'),
  loginServerName: document.getElementById('login-server-name'),
  loginOriginLabel: document.getElementById('login-origin-label'),
  loginForm: document.getElementById('login-form'),
  loginPassword: document.getElementById('login-password'),
  loginError: document.getElementById('login-error'),
  loginOpenServers: document.getElementById('login-open-servers'),

  serversView: document.getElementById('servers-view'),
  serversSubtitle: document.getElementById('servers-subtitle'),
  serversList: document.getElementById('servers-list'),
  serversRefreshBtn: document.getElementById('servers-refresh-btn'),
  serversBackBtn: document.getElementById('servers-back-btn'),
  hubInstallPwaBtn: document.getElementById('hub-install-pwa-btn'),
  filterOpenBtn: document.getElementById('filter-open-btn'),
  filterAllBtn: document.getElementById('filter-all-btn'),
  addServerForm: document.getElementById('add-server-form'),
  newServerName: document.getElementById('new-server-name'),
  newServerUrl: document.getElementById('new-server-url'),

  appView: document.getElementById('app-view'),
  sidebar: document.getElementById('sidebar'),
  sidebarBackdrop: document.getElementById('sidebar-backdrop'),
  sidebarServerName: document.getElementById('sidebar-server-name'),
  sidebarTunnelBadge: document.getElementById('sidebar-tunnel-badge'),
  quickAccessList: document.getElementById('quick-access-list'),
  drivesList: document.getElementById('drives-list'),
  menuBtn: document.getElementById('menu-btn'),
  closeSidebarBtn: document.getElementById('close-sidebar-btn'),
  openServersBtn: document.getElementById('open-servers-btn'),
  openSettingsBtn: document.getElementById('open-settings-btn'),
  openConnectBtn: document.getElementById('open-connect-btn'),
  installPwaBtn: document.getElementById('install-pwa-btn'),
  logoutBtn: document.getElementById('logout-btn'),

  breadcrumbs: document.getElementById('breadcrumbs'),
  searchForm: document.getElementById('search-form'),
  searchInput: document.getElementById('search-input'),
  clearSearchBtn: document.getElementById('clear-search-btn'),
  sortSelect: document.getElementById('sort-select'),
  viewToggleBtn: document.getElementById('view-toggle-btn'),
  uploadInput: document.getElementById('upload-input'),

  selectionBar: document.getElementById('selection-bar'),
  selectionCount: document.getElementById('selection-count'),
  downloadSelectedBtn: document.getElementById('download-selected-btn'),
  clearSelectionBtn: document.getElementById('clear-selection-btn'),
  statusBanner: document.getElementById('status-banner'),
  dropZone: document.getElementById('drop-zone'),
  dropOverlay: document.getElementById('drop-overlay'),
  fileList: document.getElementById('file-list'),

  previewModal: document.getElementById('preview-modal'),
  previewTitle: document.getElementById('preview-title'),
  previewMeta: document.getElementById('preview-meta'),
  previewDownloadLink: document.getElementById('preview-download-link'),
  previewBody: document.getElementById('preview-body'),
  closePreviewBtn: document.getElementById('close-preview-btn'),

  connectModal: document.getElementById('connect-modal'),
  connectBody: document.getElementById('connect-body'),
  closeConnectBtn: document.getElementById('close-connect-btn'),

  settingsModal: document.getElementById('settings-modal'),
  closeSettingsBtn: document.getElementById('close-settings-btn'),
  settingsForm: document.getElementById('settings-form'),
  settingsServerName: document.getElementById('settings-server-name'),
  settingsRemoteConfigUrl: document.getElementById('settings-remote-config-url'),
  settingsAutoUpdate: document.getElementById('settings-auto-update'),
  settingsCurrentPassword: document.getElementById('settings-current-password'),
  settingsNewPassword: document.getElementById('settings-new-password'),
  settingsStatus: document.getElementById('settings-status'),
  settingsCheckUpdateBtn: document.getElementById('settings-check-update-btn'),

  uploadToast: document.getElementById('upload-toast'),
  uploadToastTitle: document.getElementById('upload-toast-title'),
  uploadToastPct: document.getElementById('upload-toast-pct'),
  uploadProgressFill: document.getElementById('upload-progress-fill'),

  ptrIndicator: document.getElementById('ptr-indicator'),
  ptrLabel: document.getElementById('ptr-label'),
};

const ICONS = {
  folder: '<svg class="ico" viewBox="0 0 24 24"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
  drive: '<svg class="ico" viewBox="0 0 24 24"><line x1="22" y1="12" x2="2" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" y1="16" x2="6.01" y2="16"/><line x1="10" y1="16" x2="10.01" y2="16"/></svg>',
  image: '<svg class="ico" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>',
  video: '<svg class="ico" viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="16" rx="2"/><polygon points="10 9 15 12 10 15 10 9"/></svg>',
  audio: '<svg class="ico" viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  pdf: '<svg class="ico" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="15" x2="15" y2="15"/></svg>',
  text: '<svg class="ico" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
  file: '<svg class="ico" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
  download: '<svg class="ico" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  archive: '<svg class="ico" viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/></svg>',
  grid: '<svg class="ico" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>',
  list: '<svg class="ico" viewBox="0 0 24 24"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>',
  moreVertical: '<svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.5" fill="currentColor" stroke="none"/></svg>',
  check: '<svg class="ico" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>',
  eye: '<svg class="ico" viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
};

function toggleTheme() {
  const isDark = document.documentElement.classList.toggle('dark');
  localStorage.setItem('lan_drive_theme', isDark ? 'dark' : 'light');
}

document.querySelectorAll('.theme-toggle-btn').forEach((btn) => {
  btn.addEventListener('click', toggleTheme);
});

// ==========================================
// Per-Server Session Token & zrok2 Headers
// ==========================================
function getTokenStore() {
  try {
    const raw = sessionStorage.getItem(TOKENS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function getActiveToken() {
  const key = state.activeServerUrl || '__self__';
  return getTokenStore()[key] || '';
}

function setActiveToken(token) {
  const key = state.activeServerUrl || '__self__';
  const store = getTokenStore();
  if (token) {
    store[key] = token;
  } else {
    delete store[key];
  }
  sessionStorage.setItem(TOKENS_STORAGE_KEY, JSON.stringify(store));
}

function apiUrl(endpoint) {
  return `${state.activeServerUrl}${endpoint}`;
}

function buildApiHeaders(extra = {}) {
  const headers = {
    skip_zrok_interstitial: 'true',
    ...extra,
  };
  const token = getActiveToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function apiFetch(endpoint, options = {}) {
  const isCrossOrigin = Boolean(state.activeServerUrl);
  const res = await fetch(apiUrl(endpoint), {
    ...options,
    mode: isCrossOrigin ? 'cors' : 'same-origin',
    credentials: isCrossOrigin ? 'omit' : 'same-origin',
    headers: buildApiHeaders(options.headers || {}),
  });
  return res;
}

async function apiJson(endpoint, options = {}) {
  const res = await apiFetch(endpoint, options);
  if (res.status === 401) {
    state.authenticated = false;
    setActiveToken('');
    showView('login');
    throw new Error('Authentication required');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime()) || d.getTime() === 0) return '';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getFileIcon(entry, extraClass = '') {
  const key = entry.isDirectory
    ? 'folder'
    : entry.previewType && ICONS[entry.previewType]
      ? entry.previewType
      : 'file';
  const svg = ICONS[key] || ICONS.file;
  return extraClass ? svg.replace('class="ico"', `class="ico ${extraClass}"`) : svg;
}

function normalizeServerUrl(url) {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

function loadSavedServers() {
  try {
    const raw = localStorage.getItem(SERVERS_STORAGE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveServers(list) {
  localStorage.setItem(SERVERS_STORAGE_KEY, JSON.stringify(list));
}

function loadRemovedDefaults() {
  try {
    const raw = localStorage.getItem(REMOVED_DEFAULTS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}

function upsertSavedServer(url, label) {
  const normalized = normalizeServerUrl(url);
  if (!normalized) return;
  const list = loadSavedServers();
  const existing = list.find((s) => s.url === normalized);
  if (existing) {
    if (label && (!existing.label || existing.label === existing.url)) {
      existing.label = label;
    }
  } else {
    list.push({
      url: normalized,
      label: label || normalized,
      addedAt: new Date().toISOString(),
    });
  }
  saveServers(list);
}

function removeSavedServer(url) {
  const list = loadSavedServers().filter((s) => s.url !== url);
  saveServers(list);
  const removed = loadRemovedDefaults();
  removed.add(url);
  localStorage.setItem(REMOVED_DEFAULTS_KEY, JSON.stringify(Array.from(removed)));
}

async function seedServersFromManifest() {
  try {
    const res = await fetch('/servers.json', { cache: 'no-store' });
    if (!res.ok) return;
    const defaults = await res.json();
    if (!Array.isArray(defaults)) return;
    const removed = loadRemovedDefaults();
    for (const item of defaults) {
      const normalized = normalizeServerUrl(item?.url || '');
      if (normalized && !removed.has(normalized)) {
        upsertSavedServer(normalized, item.label || normalized);
      }
    }
  } catch {
    // Optional file
  }
}

function showView(view) {
  els.loginView.classList.toggle('hidden', view !== 'login');
  els.serversView.classList.toggle('hidden', view !== 'servers');
  els.appView.classList.toggle('hidden', view !== 'app');
}

function revokeThumbUrls() {
  state.thumbRunId += 1;
  state.thumbQueue = [];
  if (state.thumbObserver) {
    state.thumbObserver.disconnect();
    state.thumbObserver = null;
  }
  for (const url of state.thumbObjectUrls) {
    URL.revokeObjectURL(url);
  }
  state.thumbObjectUrls = [];
}

function pumpThumbQueue() {
  if (state.uploading) return;
  const maxConcurrent = 2;
  while (state.thumbInFlight < maxConcurrent && state.thumbQueue.length > 0) {
    const job = state.thumbQueue.shift();
    if (!job || job.runId !== state.thumbRunId) continue;
    state.thumbInFlight += 1;
    apiFetch(`/api/preview?path=${encodeURIComponent(job.entryPath)}`)
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob || job.runId !== state.thumbRunId) return;
        const url = URL.createObjectURL(blob);
        state.thumbObjectUrls.push(url);
        job.imgEl.src = url;
      })
      .catch(() => {})
      .finally(() => {
        state.thumbInFlight = Math.max(0, state.thumbInFlight - 1);
        setTimeout(pumpThumbQueue, 80);
      });
  }
}

function loadGridThumbnail(imgEl, entryPath) {
  if (!state.activeServerUrl) {
    imgEl.src = `/api/preview?path=${encodeURIComponent(entryPath)}`;
    return;
  }
  const runId = state.thumbRunId;
  if (!state.thumbObserver && 'IntersectionObserver' in window) {
    state.thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target;
          state.thumbObserver?.unobserve(el);
          const p = el.dataset.thumbPath;
          if (p) {
            state.thumbQueue.push({ imgEl: el, entryPath: p, runId });
            pumpThumbQueue();
          }
        }
      },
      { root: els.dropZone, rootMargin: '120px' },
    );
  }

  if (state.thumbObserver) {
    imgEl.dataset.thumbPath = entryPath;
    state.thumbObserver.observe(imgEl);
  } else {
    state.thumbQueue.push({ imgEl, entryPath, runId });
    pumpThumbQueue();
  }
}

async function connectToServer(targetUrl) {
  const normalized = targetUrl ? normalizeServerUrl(targetUrl) : '';
  const isSelf = !normalized || normalized === window.location.origin;
  state.activeServerUrl = isSelf ? '' : normalized;
  state.currentPath = '';
  state.entries = [];
  state.selected.clear();

  if (state.activeServerUrl) {
    sessionStorage.setItem(ACTIVE_SERVER_KEY, state.activeServerUrl);
    history.replaceState(null, '', `#server=${encodeURIComponent(state.activeServerUrl)}`);
  } else {
    sessionStorage.removeItem(ACTIVE_SERVER_KEY);
    if (window.location.hash) {
      history.replaceState(null, '', '/');
    }
  }

  els.loginOriginLabel.textContent = state.activeServerUrl || window.location.origin;
  els.loginError.classList.add('hidden');

  let status = null;
  try {
    const res = await apiFetch('/api/auth/status');
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      status = await res.json();
    }
  } catch {
    status = null;
  }

  if (!status || typeof status.configured !== 'boolean') {
    state.activeServerUrl = '';
    sessionStorage.removeItem(ACTIVE_SERVER_KEY);
    els.serversBackBtn.classList.add('hidden');
    await openServersDirectory();
    return;
  }

  els.serversBackBtn.classList.remove('hidden');
  state.serverName = status.serverName || 'LAN Drive';
  state.remoteUrl = status.remoteUrl || null;
  state.zrokName = status.zrokName || null;
  state.zrokState = status.zrokState || 'disabled';
  state.lanUrls = Array.isArray(status.lanUrls) ? status.lanUrls : [];
  state.authenticated = Boolean(status.authenticated);

  els.loginServerName.textContent = state.serverName;
  els.sidebarServerName.textContent = state.serverName;
  updateTunnelBadge();

  if (!state.hubMode) {
    upsertSavedServer(window.location.origin, state.serverName);
  }
  if (state.remoteUrl) {
    upsertSavedServer(state.remoteUrl, `${state.serverName} (Remote)`);
  }

  if (!status.configured) {
    els.loginError.textContent = 'Password not set yet. Run setup.bat on your laptop first.';
    els.loginError.classList.remove('hidden');
    showView('login');
    return;
  }

  if (state.authenticated) {
    await enterApp();
  } else {
    showView('login');
    els.loginPassword.focus();
  }
}

async function initAuthAndState() {
  await seedServersFromManifest();

  // Check if the current origin itself is a local laptop backend or a static Vercel host
  let selfIsBackend = false;
  try {
    const res = await fetch('/api/auth/status', { credentials: 'same-origin' });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const data = await res.json();
      if (typeof data.configured === 'boolean') {
        selfIsBackend = true;
      }
    }
  } catch {
    selfIsBackend = false;
  }

  state.hubMode = !selfIsBackend;

  // Check if URL hash or sessionStorage specifies a remote server to operate on directly inside Vercel
  const hashMatch = /^#server=(.+)$/.exec(window.location.hash);
  const hashServer = hashMatch ? decodeURIComponent(hashMatch[1]) : '';
  const storedServer = sessionStorage.getItem(ACTIVE_SERVER_KEY) || '';
  const initialTarget = hashServer || (state.hubMode ? storedServer : '');

  if (window.location.hash === '#servers') {
    await openServersDirectory();
    return;
  }

  if (initialTarget) {
    await connectToServer(initialTarget);
    return;
  }

  if (state.hubMode) {
    els.serversBackBtn.classList.add('hidden');
    els.serversSubtitle.textContent =
      'Online Hub — select any open laptop server to browse and download directly here';
    await openServersDirectory();
    return;
  }

  await connectToServer('');
}

function updateTunnelBadge() {
  const el = els.sidebarTunnelBadge;
  el.className = 'badge';
  if (state.remoteUrl) {
    el.classList.add('online');
    el.innerHTML = `<span class="status-dot online"></span><span>${escapeHtml(state.zrokName || 'online')}</span>`;
  } else if (state.zrokState === 'starting' || state.zrokState === 'reconnecting') {
    el.classList.add('muted-badge');
    el.textContent = 'zrok2: connecting...';
  } else {
    el.classList.add('muted-badge');
    el.textContent = 'LAN only';
  }
}

async function enterApp() {
  showView('app');
  const roots = await apiJson('/api/roots');
  state.serverName = roots.serverName || state.serverName;
  state.quickAccess = roots.quickAccess || [];
  state.drives = roots.drives || [];
  state.lanUrls = roots.lanUrls || state.lanUrls;
  state.remoteUrl = roots.remoteUrl || state.remoteUrl;
  state.zrokName = roots.zrokName || state.zrokName;
  state.zrokState = roots.zrokState || state.zrokState;

  els.sidebarServerName.textContent = state.serverName;
  updateTunnelBadge();

  if (state.remoteUrl) {
    upsertSavedServer(state.remoteUrl, `${state.serverName} (Remote)`);
  }

  renderSidebar();
  applyViewMode();

  const defaultPath = state.quickAccess[0]?.path || state.drives[0]?.path || 'C:\\';
  await loadDirectory(defaultPath);
}

function renderSidebar() {
  const renderItems = (container, items, icon) => {
    container.innerHTML = '';
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'nav-item';
      if (state.currentPath.toLowerCase() === item.path.toLowerCase()) {
        btn.classList.add('active');
      }
      btn.innerHTML = `<span>${icon}</span><span class="truncate">${escapeHtml(item.name)}</span>`;
      btn.addEventListener('click', () => {
        closeSidebar();
        loadDirectory(item.path);
      });
      container.appendChild(btn);
    }
  };

  renderItems(els.quickAccessList, state.quickAccess, ICONS.folder);
  renderItems(els.drivesList, state.drives, ICONS.drive);
}

async function loadDirectory(targetPath) {
  state.searchQuery = '';
  state.searchTruncated = false;
  els.searchInput.value = '';
  els.clearSearchBtn.classList.add('hidden');
  state.selected.clear();
  updateSelectionBar();

  const params = new URLSearchParams({
    path: targetPath,
    sort: state.sort,
    order: state.order,
  });

  els.statusBanner.classList.add('hidden');
  els.fileList.innerHTML = '<div class="empty-state">Loading folder...</div>';

  try {
    const data = await apiJson(`/api/files?${params.toString()}`);
    state.currentPath = data.path;
    state.parentPath = data.parent;
    state.entries = data.entries || [];
    renderSidebar();
    renderBreadcrumbs();
    renderFileList();
  } catch (err) {
    els.fileList.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
  }
}

async function runSearch(query) {
  const trimmed = query.trim();
  if (!trimmed) {
    await loadDirectory(state.currentPath);
    return;
  }

  state.searchQuery = trimmed;
  els.clearSearchBtn.classList.remove('hidden');
  state.selected.clear();
  updateSelectionBar();

  els.fileList.innerHTML = '<div class="empty-state">Searching...</div>';
  const params = new URLSearchParams({
    path: state.currentPath,
    q: trimmed,
  });

  try {
    const data = await apiJson(`/api/search?${params.toString()}`);
    state.entries = data.results || [];
    state.searchTruncated = Boolean(data.truncated);
    els.statusBanner.classList.remove('hidden');
    els.statusBanner.textContent = `Search "${trimmed}" in ${state.currentPath}: ${state.entries.length} match(es)${
      state.searchTruncated ? ' (limit reached)' : ''
    }`;
    renderFileList();
  } catch (err) {
    els.fileList.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
  }
}

function renderBreadcrumbs() {
  els.breadcrumbs.innerHTML = '';
  if (!state.currentPath) return;

  const parts = state.currentPath.split('\\').filter(Boolean);
  let acc = '';
  parts.forEach((part, index) => {
    if (index === 0 && /^[a-zA-Z]:$/.test(part)) {
      acc = `${part}\\`;
    } else {
      acc = acc.endsWith('\\') ? `${acc}${part}` : `${acc}\\${part}`;
    }
    const target = acc;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `crumb${index === parts.length - 1 ? ' current' : ''}`;
    btn.textContent = index === 0 ? `${part}\\` : part;
    btn.addEventListener('click', () => loadDirectory(target));
    els.breadcrumbs.appendChild(btn);

    if (index < parts.length - 1) {
      const sep = document.createElement('span');
      sep.className = 'muted';
      sep.textContent = '/';
      els.breadcrumbs.appendChild(sep);
    }
  });
}

function applyViewMode() {
  const isGrid = state.viewMode === 'grid';
  els.fileList.classList.toggle('grid-mode', isGrid);
  els.fileList.classList.toggle('list-mode', !isGrid);
  els.viewToggleBtn.innerHTML = isGrid ? ICONS.list : ICONS.grid;
  els.viewToggleBtn.title = isGrid ? 'Switch to list view' : 'Switch to grid view';
}

function extractFilenameFromDisposition(disposition, fallback) {
  if (!disposition) return fallback;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8 && utf8[1]) {
    try {
      return decodeURIComponent(utf8[1]);
    } catch {
      return fallback;
    }
  }
  const plain = /filename="([^"]+)"/i.exec(disposition);
  return plain && plain[1] ? plain[1] : fallback;
}

async function downloadViaTunnel(endpoint, fallbackName, fetchOptions = {}) {
  els.uploadToast.classList.remove('hidden');
  els.uploadToastTitle.textContent = `Downloading ${fallbackName}...`;
  els.uploadToastPct.textContent = '';
  els.uploadProgressFill.style.width = '35%';

  try {
    const res = await apiFetch(endpoint, fetchOptions);
    if (!res.ok) {
      throw new Error(`Download failed (${res.status})`);
    }
    els.uploadProgressFill.style.width = '85%';
    const blob = await res.blob();
    const filename = extractFilenameFromDisposition(
      res.headers.get('content-disposition'),
      fallbackName,
    );
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 4000);

    els.uploadToastTitle.textContent = `Downloaded ${filename}`;
    els.uploadProgressFill.style.width = '100%';
  } catch (err) {
    els.uploadToastTitle.textContent = err.message || 'Download failed';
  } finally {
    setTimeout(() => els.uploadToast.classList.add('hidden'), 1800);
  }
}

function closeAllCardMenus() {
  document.querySelectorAll('.card-menu').forEach((el) => el.classList.add('hidden'));
}

function renderFileList() {
  revokeThumbUrls();
  els.fileList.innerHTML = '';
  if (state.entries.length === 0) {
    els.fileList.innerHTML = '<div class="empty-state">This folder is empty.</div>';
    return;
  }

  const isGrid = state.viewMode === 'grid';

  for (const entry of state.entries) {
    const isChecked = state.selected.has(entry.path);
    const downloadEndpoint = entry.isDirectory
      ? `/api/download-zip?path=${encodeURIComponent(entry.path)}`
      : `/api/download?path=${encodeURIComponent(entry.path)}`;
    const downloadName = entry.isDirectory ? `${entry.name}.zip` : entry.name;

    if (isGrid) {
      const card = document.createElement('div');
      card.className = `file-card${entry.accessible ? '' : ' inaccessible'}${isChecked ? ' selected-card' : ''}`;
      const isImg = !entry.isDirectory && entry.previewType === 'image' && entry.accessible;

      card.innerHTML = `
        <div class="file-card-thumb${entry.isDirectory ? ' is-dir' : ''}">
          ${isImg ? '<img loading="lazy" alt="" />' : getFileIcon(entry, 'ico-xl')}
          ${isChecked ? `<span class="card-selected-badge" aria-label="Selected">${ICONS.check}</span>` : ''}
        </div>
        <div class="file-card-footer">
          <div class="file-card-info">
            <button type="button" class="file-name-btn truncate" title="${escapeHtml(entry.path)}">${escapeHtml(entry.name)}</button>
            <div class="file-meta">${entry.isDirectory ? 'Folder' : formatBytes(entry.size)}</div>
          </div>
          ${
            entry.accessible
              ? `<button type="button" class="icon-btn card-menu-btn" aria-label="Actions for ${escapeHtml(entry.name)}">${ICONS.moreVertical}</button>`
              : ''
          }
        </div>
        ${
          entry.accessible
            ? `<div class="card-menu hidden" role="menu">
                <button type="button" class="card-menu-item menu-open">${entry.isDirectory ? ICONS.folder : ICONS.eye}<span>${entry.isDirectory ? 'Open folder' : 'Preview'}</span></button>
                <button type="button" class="card-menu-item menu-select">${ICONS.check}<span>${isChecked ? 'Deselect' : 'Select'}</span></button>
                <button type="button" class="card-menu-item menu-dl">${entry.isDirectory ? ICONS.archive : ICONS.download}<span>${entry.isDirectory ? 'Download ZIP' : 'Download'}</span></button>
              </div>`
            : ''
        }
      `;

      if (isImg) {
        loadGridThumbnail(card.querySelector('img'), entry.path);
      }

      const openTarget = () => handleEntryClick(entry);
      card.querySelector('.file-card-thumb').addEventListener('click', openTarget);
      card.querySelector('.file-name-btn').addEventListener('click', openTarget);

      const menuBtn = card.querySelector('.card-menu-btn');
      const menu = card.querySelector('.card-menu');
      if (menuBtn && menu) {
        menuBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const wasOpen = !menu.classList.contains('hidden');
          closeAllCardMenus();
          if (!wasOpen) menu.classList.remove('hidden');
        });
        menu.querySelector('.menu-open').addEventListener('click', (ev) => {
          ev.stopPropagation();
          closeAllCardMenus();
          handleEntryClick(entry);
        });
        menu.querySelector('.menu-select').addEventListener('click', (ev) => {
          ev.stopPropagation();
          closeAllCardMenus();
          toggleSelect(entry.path, !state.selected.has(entry.path));
          renderFileList();
        });
        menu.querySelector('.menu-dl').addEventListener('click', (ev) => {
          ev.stopPropagation();
          closeAllCardMenus();
          downloadViaTunnel(downloadEndpoint, downloadName);
        });
      }

      els.fileList.appendChild(card);
    } else {
      const row = document.createElement('div');
      row.className = `file-row${entry.accessible ? '' : ' inaccessible'}`;
      row.innerHTML = `
        <input type="checkbox" ${isChecked ? 'checked' : ''} ${entry.accessible ? '' : 'disabled'} aria-label="Select ${escapeHtml(entry.name)}" />
        <div class="file-icon${entry.isDirectory ? ' is-dir' : ''}">${getFileIcon(entry)}</div>
        <button type="button" class="file-name-btn truncate" title="${escapeHtml(entry.path)}">
          ${escapeHtml(entry.name)}
          ${state.searchQuery ? `<div class="muted small truncate">${escapeHtml(entry.path)}</div>` : ''}
        </button>
        <div class="file-meta hide-mobile">${entry.isDirectory ? 'Folder' : formatBytes(entry.size)}</div>
        <div class="file-meta hide-mobile">${formatDate(entry.modifiedAt)}</div>
        <div class="row gap-sm">
          ${
            entry.accessible
              ? `<button type="button" class="btn sm dl-btn">${entry.isDirectory ? `${ICONS.archive}<span>ZIP</span>` : `${ICONS.download}<span>Download</span>`}</button>`
              : '<span class="muted small">Restricted</span>'
          }
        </div>
      `;

      const checkbox = row.querySelector('input[type="checkbox"]');
      checkbox.addEventListener('change', () => toggleSelect(entry.path, checkbox.checked));
      row.querySelector('.file-name-btn').addEventListener('click', () => handleEntryClick(entry));
      const dlBtn = row.querySelector('.dl-btn');
      if (dlBtn) {
        dlBtn.addEventListener('click', () => downloadViaTunnel(downloadEndpoint, downloadName));
      }

      els.fileList.appendChild(row);
    }
  }
}

function toggleSelect(filePath, checked) {
  if (checked) {
    state.selected.add(filePath);
  } else {
    state.selected.delete(filePath);
  }
  updateSelectionBar();
}

function updateSelectionBar() {
  const count = state.selected.size;
  els.selectionBar.classList.toggle('hidden', count === 0);
  els.selectionCount.textContent = `${count} item${count === 1 ? '' : 's'} selected`;
}

function handleEntryClick(entry) {
  if (!entry.accessible) return;
  if (entry.isDirectory) {
    loadDirectory(entry.path);
  } else {
    openPreview(entry);
  }
}

async function openPreview(entry) {
  const previewEndpoint = `/api/preview?path=${encodeURIComponent(entry.path)}`;
  const downloadEndpoint = `/api/download?path=${encodeURIComponent(entry.path)}`;

  if (state.activePreviewObjectUrl) {
    URL.revokeObjectURL(state.activePreviewObjectUrl);
    state.activePreviewObjectUrl = null;
  }

  els.previewTitle.textContent = entry.name;
  els.previewMeta.textContent = `${formatBytes(entry.size)} • ${entry.mimeType}`;
  els.previewDownloadLink.onclick = (ev) => {
    ev.preventDefault();
    downloadViaTunnel(downloadEndpoint, entry.name);
  };
  els.previewBody.innerHTML = '<div class="muted">Loading preview...</div>';
  els.previewModal.classList.remove('hidden');

  if (entry.previewType === 'text' && entry.size <= 1024 * 1024) {
    try {
      const res = await apiFetch(previewEndpoint);
      if (!res.ok) throw new Error('Preview failed');
      const text = await res.text();
      const pre = document.createElement('pre');
      pre.className = 'preview-text';
      pre.textContent = text;
      els.previewBody.innerHTML = '';
      els.previewBody.appendChild(pre);
    } catch {
      els.previewBody.innerHTML = '<div class="muted">Could not load text preview.</div>';
    }
    return;
  }

  if (['image', 'video', 'audio', 'pdf'].includes(entry.previewType)) {
    try {
      let mediaSrc = previewEndpoint;
      if (state.activeServerUrl) {
        const res = await apiFetch(previewEndpoint);
        if (!res.ok) throw new Error('Preview failed');
        const blob = await res.blob();
        mediaSrc = URL.createObjectURL(blob);
        state.activePreviewObjectUrl = mediaSrc;
      }

      if (entry.previewType === 'image') {
        els.previewBody.innerHTML = `<img src="${mediaSrc}" alt="${escapeHtml(entry.name)}" />`;
      } else if (entry.previewType === 'video') {
        els.previewBody.innerHTML = `<video src="${mediaSrc}" controls playsinline></video>`;
      } else if (entry.previewType === 'audio') {
        els.previewBody.innerHTML = `<audio src="${mediaSrc}" controls></audio>`;
      } else if (entry.previewType === 'pdf') {
        els.previewBody.innerHTML = `<iframe src="${mediaSrc}" title="${escapeHtml(entry.name)}"></iframe>`;
      }
    } catch {
      els.previewBody.innerHTML = '<div class="muted">Could not load preview.</div>';
    }
    return;
  }

  els.previewBody.innerHTML = `
    <div class="stack" style="text-align:center;align-items:center;">
      <div class="muted">${getFileIcon(entry, 'ico-xl')}</div>
      <div class="muted">Preview is not available for this file type or size.</div>
    </div>
  `;
}

function closePreview() {
  els.previewModal.classList.add('hidden');
  els.previewBody.innerHTML = '';
  if (state.activePreviewObjectUrl) {
    URL.revokeObjectURL(state.activePreviewObjectUrl);
    state.activePreviewObjectUrl = null;
  }
}

async function downloadSelectedAsZip() {
  const paths = Array.from(state.selected);
  if (paths.length === 0) return;

  await downloadViaTunnel('/api/download-zip', 'lan-drive-selection.zip', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths, name: 'lan-drive-selection.zip' }),
  });
}

function uploadFiles(fileList) {
  if (!fileList || fileList.length === 0 || !state.currentPath) return;

  state.uploading = true;
  const formData = new FormData();
  for (const file of fileList) {
    formData.append('files', file, file.name);
  }

  els.uploadToast.classList.remove('hidden');
  els.uploadToastTitle.textContent = `Uploading ${fileList.length} file(s)...`;
  els.uploadToastPct.textContent = '0%';
  els.uploadProgressFill.style.width = '0%';

  const xhr = new XMLHttpRequest();
  xhr.open('POST', apiUrl(`/api/upload?path=${encodeURIComponent(state.currentPath)}`));
  xhr.withCredentials = !state.activeServerUrl;
  xhr.setRequestHeader('skip_zrok_interstitial', 'true');
  const token = getActiveToken();
  if (token) {
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
  }

  xhr.upload.onprogress = (ev) => {
    if (ev.lengthComputable) {
      const pct = Math.round((ev.loaded / ev.total) * 100);
      els.uploadToastPct.textContent = `${pct}%`;
      els.uploadProgressFill.style.width = `${pct}%`;
    }
  };

  xhr.onload = () => {
    state.uploading = false;
    if (xhr.status >= 200 && xhr.status < 300) {
      els.uploadToastTitle.textContent = 'Upload complete!';
      els.uploadToastPct.textContent = '100%';
      els.uploadProgressFill.style.width = '100%';
      loadDirectory(state.currentPath);
    } else if (xhr.status === 429) {
      els.uploadToastTitle.textContent = 'Tunnel rate-limited (429). Wait a few seconds and retry.';
    } else {
      let errMsg = `Upload failed (${xhr.status})`;
      try {
        const parsed = JSON.parse(xhr.responseText);
        if (parsed?.error) errMsg = parsed.error;
      } catch {}
      els.uploadToastTitle.textContent = errMsg;
    }
    setTimeout(() => els.uploadToast.classList.add('hidden'), 3200);
    pumpThumbQueue();
  };

  xhr.onerror = () => {
    state.uploading = false;
    els.uploadToastTitle.textContent = 'Upload network error (check folder permissions or connection)';
    setTimeout(() => els.uploadToast.classList.add('hidden'), 3500);
    pumpThumbQueue();
  };

  xhr.send(formData);
}

// ==========================================
// Servers Directory Page (Open Servers Hub)
// ==========================================
async function probeServer(server) {
  const start = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(`${server.url}/api/health`, {
      mode: 'cors',
      cache: 'no-store',
      headers: { skip_zrok_interstitial: 'true' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return { ...server, online: false, latencyMs: null, info: null };
    const info = await res.json();
    return {
      ...server,
      online: Boolean(info.ok),
      latencyMs: Math.round(performance.now() - start),
      info,
    };
  } catch {
    clearTimeout(timer);
    return { ...server, online: false, latencyMs: null, info: null };
  }
}

async function openServersDirectory() {
  showView('servers');
  const hasConnectedTarget = Boolean(state.activeServerUrl) || !state.hubMode;
  els.serversBackBtn.classList.toggle('hidden', !hasConnectedTarget);
  await refreshServersList();
}

async function refreshServersList() {
  const saved = loadSavedServers();
  els.serversList.innerHTML = '<div class="empty-state">Checking open servers...</div>';

  const probed = await Promise.all(saved.map(probeServer));

  let addedAny = false;
  for (const item of probed) {
    if (item.online && item.info?.remoteUrl) {
      const normalized = normalizeServerUrl(item.info.remoteUrl);
      if (normalized && !saved.some((s) => s.url === normalized)) {
        upsertSavedServer(normalized, `${item.info.name || 'LAN Drive'} (Remote)`);
        addedAny = true;
      }
    }
  }

  const finalList = addedAny ? await Promise.all(loadSavedServers().map(probeServer)) : probed;

  const filtered =
    state.serverFilter === 'open' ? finalList.filter((s) => s.online) : finalList;

  if (filtered.length === 0) {
    els.serversList.innerHTML = `
      <div class="empty-state">
        ${
          state.serverFilter === 'open'
            ? 'No open servers responded right now. Switch to "All Saved" or add a zrok2 HTTPS URL above.'
            : 'No saved servers yet. Add a zrok2 HTTPS or LAN URL above.'
        }
      </div>
    `;
    return;
  }

  els.serversList.innerHTML = '';
  for (const srv of filtered) {
    const currentEffectiveUrl = state.activeServerUrl || (!state.hubMode ? window.location.origin : '');
    const isCurrent = Boolean(currentEffectiveUrl) && srv.url === currentEffectiveUrl;
    const isRemote = srv.url.startsWith('https://');
    const title = srv.info?.name || srv.label || srv.url;

    const card = document.createElement('div');
    card.className = `server-card${srv.online ? ' online-card' : ''}`;
    card.innerHTML = `
      <div class="row space-between gap-sm">
        <strong class="truncate">${escapeHtml(title)}</strong>
        <span class="badge ${srv.online ? 'online' : 'offline'}">
          <span class="status-dot ${srv.online ? 'online' : 'offline'}"></span>
          ${srv.online ? `Online · ${srv.latencyMs}ms` : 'Offline'}
        </span>
      </div>
      <div class="row gap-sm wrap">
        <span class="badge ${isRemote ? 'remote' : 'muted-badge'}">
          ${isRemote ? 'zrok2 Tunnel' : 'Local LAN'}
        </span>
        ${isCurrent ? '<span class="badge muted-badge">Connected</span>' : ''}
      </div>
      <div class="server-card-url">${escapeHtml(srv.url)}</div>
      <div class="row gap-sm" style="margin-top:auto;">
        <button type="button" class="btn ${srv.online ? 'primary' : 'ghost'} full connect-srv-btn">
          ${isCurrent ? 'Open' : 'Connect'}
        </button>
        ${
          !state.hubMode && srv.url === window.location.origin
            ? ''
            : `<button type="button" class="btn danger-ghost sm remove-srv-btn">Remove</button>`
        }
      </div>
    `;

    card.querySelector('.connect-srv-btn').addEventListener('click', () => {
      if (isCurrent) {
        closeServersDirectory();
      } else {
        connectToServer(srv.url);
      }
    });

    const removeBtn = card.querySelector('.remove-srv-btn');
    if (removeBtn) {
      removeBtn.addEventListener('click', () => {
        removeSavedServer(srv.url);
        refreshServersList();
      });
    }

    els.serversList.appendChild(card);
  }
}

function closeServersDirectory() {
  if (state.hubMode && !state.activeServerUrl) return;
  if (state.authenticated) {
    if (!state.currentPath) {
      enterApp();
    } else {
      showView('app');
    }
  } else {
    showView('login');
  }
}

function openConnectModal() {
  const rows = [];
  if (state.remoteUrl) {
    rows.push({
      label: `Remote HTTPS (zrok2: ${state.zrokName})`,
      url: state.remoteUrl,
    });
  }
  for (const url of state.lanUrls) {
    rows.push({ label: 'Local Wi-Fi / LAN', url });
  }
  if (rows.length === 0) {
    rows.push({ label: 'Active Host', url: state.activeServerUrl || window.location.origin });
  }

  els.connectBody.innerHTML = '';
  for (const item of rows) {
    const wrap = document.createElement('div');
    wrap.className = 'stack';
    wrap.innerHTML = `
      <span class="muted small">${escapeHtml(item.label)}</span>
      <div class="link-box">
        <code>${escapeHtml(item.url)}</code>
        <button type="button" class="btn sm">Copy</button>
      </div>
    `;
    const copyBtn = wrap.querySelector('button');
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(item.url);
        copyBtn.textContent = 'Copied!';
        setTimeout(() => (copyBtn.textContent = 'Copy'), 1500);
      } catch {
        copyBtn.textContent = 'Failed';
      }
    });
    els.connectBody.appendChild(wrap);
  }

  els.connectModal.classList.remove('hidden');
}

function openSidebar() {
  els.sidebar.classList.add('open');
  els.sidebarBackdrop.classList.remove('hidden');
}

function closeSidebar() {
  els.sidebar.classList.remove('open');
  els.sidebarBackdrop.classList.add('hidden');
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Event Listeners
els.loginForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  els.loginError.classList.add('hidden');
  try {
    const data = await apiJson('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: els.loginPassword.value }),
    });
    if (data.token) {
      setActiveToken(data.token);
    }
    els.loginPassword.value = '';
    state.authenticated = true;
    await enterApp();
  } catch (err) {
    els.loginError.textContent = err.message;
    els.loginError.classList.remove('hidden');
  }
});

els.loginOpenServers.addEventListener('click', () => {
  openServersDirectory();
});

els.openServersBtn.addEventListener('click', () => {
  closeSidebar();
  openServersDirectory();
});

els.serversBackBtn.addEventListener('click', closeServersDirectory);
els.serversRefreshBtn.addEventListener('click', refreshServersList);

els.filterOpenBtn.addEventListener('click', () => {
  state.serverFilter = 'open';
  els.filterOpenBtn.classList.add('active');
  els.filterAllBtn.classList.remove('active');
  refreshServersList();
});

els.filterAllBtn.addEventListener('click', () => {
  state.serverFilter = 'all';
  els.filterAllBtn.classList.add('active');
  els.filterOpenBtn.classList.remove('active');
  refreshServersList();
});

els.addServerForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const url = normalizeServerUrl(els.newServerUrl.value);
  if (!url) {
    alert('Please enter a valid http:// or https:// server URL.');
    return;
  }
  const label = els.newServerName.value.trim() || url;
  upsertSavedServer(url, label);
  els.newServerName.value = '';
  els.newServerUrl.value = '';
  refreshServersList();
});

els.menuBtn.addEventListener('click', openSidebar);
els.closeSidebarBtn.addEventListener('click', closeSidebar);
els.sidebarBackdrop.addEventListener('click', closeSidebar);

els.openConnectBtn.addEventListener('click', () => {
  closeSidebar();
  openConnectModal();
});
els.closeConnectBtn.addEventListener('click', () => els.connectModal.classList.add('hidden'));
els.connectModal.addEventListener('click', (ev) => {
  if (ev.target === els.connectModal) els.connectModal.classList.add('hidden');
});

async function openSettingsModal() {
  els.settingsStatus.textContent = '';
  els.settingsCurrentPassword.value = '';
  els.settingsNewPassword.value = '';
  els.settingsModal.classList.remove('hidden');
  try {
    const data = await apiJson('/api/settings');
    els.settingsServerName.value = data.serverName || state.serverName;
    els.settingsRemoteConfigUrl.value = data.remoteConfigUrl || '';
    els.settingsAutoUpdate.checked = Boolean(data.autoUpdate);
  } catch (err) {
    els.settingsStatus.textContent = err.message;
  }
}

els.openSettingsBtn.addEventListener('click', () => {
  closeSidebar();
  openSettingsModal();
});
els.closeSettingsBtn.addEventListener('click', () => els.settingsModal.classList.add('hidden'));
els.settingsModal.addEventListener('click', (ev) => {
  if (ev.target === els.settingsModal) els.settingsModal.classList.add('hidden');
});

els.settingsForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  els.settingsStatus.textContent = 'Saving...';
  try {
    const payload = {
      serverName: els.settingsServerName.value.trim(),
      remoteConfigUrl: els.settingsRemoteConfigUrl.value.trim(),
      autoUpdate: els.settingsAutoUpdate.checked,
    };
    if (els.settingsNewPassword.value) {
      payload.currentPassword = els.settingsCurrentPassword.value;
      payload.newPassword = els.settingsNewPassword.value;
    }
    const res = await apiJson('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    state.serverName = res.serverName || state.serverName;
    els.sidebarServerName.textContent = state.serverName;
    els.loginServerName.textContent = state.serverName;
    els.settingsCurrentPassword.value = '';
    els.settingsNewPassword.value = '';
    els.settingsStatus.textContent = `Saved (${(res.changed || []).join(', ') || 'no changes'}).`;
  } catch (err) {
    els.settingsStatus.textContent = err.message;
  }
});

els.settingsCheckUpdateBtn.addEventListener('click', async () => {
  els.settingsStatus.textContent = 'Checking updates...';
  try {
    const res = await apiJson('/api/settings/check-update', { method: 'POST' });
    const details = (res.result?.details || []).join(' • ');
    els.settingsStatus.textContent = details || 'Checked — up to date.';
    if (res.serverName) {
      state.serverName = res.serverName;
      els.sidebarServerName.textContent = state.serverName;
    }
  } catch (err) {
    els.settingsStatus.textContent = err.message;
  }
});

els.logoutBtn.addEventListener('click', async () => {
  await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  setActiveToken('');
  state.authenticated = false;
  closeSidebar();
  showView('login');
});

els.searchForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  runSearch(els.searchInput.value);
});

els.clearSearchBtn.addEventListener('click', () => {
  loadDirectory(state.currentPath);
});

els.sortSelect.addEventListener('change', () => {
  const [sort, order] = els.sortSelect.value.split(':');
  state.sort = sort;
  state.order = order;
  if (state.currentPath) {
    loadDirectory(state.currentPath);
  }
});

els.viewToggleBtn.addEventListener('click', () => {
  state.viewMode = state.viewMode === 'grid' ? 'list' : 'grid';
  localStorage.setItem('lan_drive_view_mode', state.viewMode);
  applyViewMode();
  renderFileList();
});

els.uploadInput.addEventListener('change', () => {
  if (els.uploadInput.files?.length) {
    uploadFiles(els.uploadInput.files);
    els.uploadInput.value = '';
  }
});

// Drag & Drop Uploads
let dragDepth = 0;
els.dropZone.addEventListener('dragenter', (ev) => {
  ev.preventDefault();
  dragDepth += 1;
  els.dropOverlay.classList.remove('hidden');
});
els.dropZone.addEventListener('dragover', (ev) => ev.preventDefault());
els.dropZone.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) els.dropOverlay.classList.add('hidden');
});
els.dropZone.addEventListener('drop', (ev) => {
  ev.preventDefault();
  dragDepth = 0;
  els.dropOverlay.classList.add('hidden');
  if (ev.dataTransfer?.files?.length) {
    uploadFiles(ev.dataTransfer.files);
  }
});

els.downloadSelectedBtn.addEventListener('click', downloadSelectedAsZip);
els.clearSelectionBtn.addEventListener('click', () => {
  state.selected.clear();
  updateSelectionBar();
  renderFileList();
});

els.closePreviewBtn.addEventListener('click', closePreview);
els.previewModal.addEventListener('click', (ev) => {
  if (ev.target === els.previewModal) closePreview();
});
document.addEventListener('click', () => closeAllCardMenus());
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    closeAllCardMenus();
    closePreview();
    els.connectModal.classList.add('hidden');
    els.settingsModal.classList.add('hidden');
  }
});

// PWA Service Worker & Install Prompt
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

async function triggerInstallPrompt() {
  if (!state.deferredInstallPrompt) return;
  state.deferredInstallPrompt.prompt();
  await state.deferredInstallPrompt.userChoice;
  state.deferredInstallPrompt = null;
  els.installPwaBtn.classList.add('hidden');
  els.hubInstallPwaBtn.classList.add('hidden');
}

window.addEventListener('beforeinstallprompt', (ev) => {
  ev.preventDefault();
  state.deferredInstallPrompt = ev;
  els.installPwaBtn.classList.remove('hidden');
  els.hubInstallPwaBtn.classList.remove('hidden');
});

els.installPwaBtn.addEventListener('click', triggerInstallPrompt);
els.hubInstallPwaBtn.addEventListener('click', triggerInstallPrompt);

// Pull-to-Refresh across all views (Login, Servers Directory, File Browser)
function setupPullToRefresh() {
  let startY = 0;
  let pulling = false;
  let refreshing = false;
  const threshold = 72;
  const maxPull = 115;

  function isAtScrollTop() {
    if (!els.appView.classList.contains('hidden')) {
      return els.dropZone.scrollTop <= 0;
    }
    return (window.scrollY || document.documentElement.scrollTop || 0) <= 0;
  }

  function hasOpenModalOrDrawer() {
    return (
      !els.previewModal.classList.contains('hidden') ||
      !els.connectModal.classList.contains('hidden') ||
      !els.settingsModal.classList.contains('hidden') ||
      els.sidebar.classList.contains('open')
    );
  }

  async function runForceRefresh() {
    if (!els.serversView.classList.contains('hidden')) {
      await seedServersFromManifest();
      await refreshServersList();
    } else if (!els.appView.classList.contains('hidden')) {
      if (state.searchQuery) {
        await runSearch(state.searchQuery);
      } else if (state.currentPath) {
        await loadDirectory(state.currentPath);
      } else {
        await enterApp();
      }
    } else {
      await connectToServer(state.activeServerUrl);
    }
  }

  document.addEventListener(
    'touchstart',
    (ev) => {
      if (refreshing || ev.touches.length !== 1 || hasOpenModalOrDrawer() || !isAtScrollTop()) {
        pulling = false;
        return;
      }
      startY = ev.touches[0].clientY;
      pulling = true;
    },
    { passive: true },
  );

  document.addEventListener(
    'touchmove',
    (ev) => {
      if (!pulling || refreshing) return;
      const dy = ev.touches[0].clientY - startY;
      if (dy <= 6) {
        els.ptrIndicator.classList.remove('visible', 'dragging');
        els.ptrIndicator.style.transform = 'translateY(-60px)';
        return;
      }
      if (!isAtScrollTop()) {
        pulling = false;
        return;
      }
      const pull = Math.min(maxPull, dy * 0.55);
      els.ptrIndicator.classList.add('visible', 'dragging');
      els.ptrIndicator.style.transform = `translateY(${Math.round(pull - 44)}px)`;
      els.ptrLabel.textContent = pull >= threshold ? 'Release to refresh' : 'Pull to refresh';
    },
    { passive: true },
  );

  document.addEventListener(
    'touchend',
    async () => {
      if (!pulling || refreshing) return;
      pulling = false;
      const currentTransform = els.ptrIndicator.style.transform;
      const match = /translateY\((-?\d+)px\)/.exec(currentTransform);
      const y = match ? Number(match[1]) : -60;
      const pulledEnough = y + 44 >= threshold;

      els.ptrIndicator.classList.remove('dragging');
      if (!pulledEnough) {
        els.ptrIndicator.classList.remove('visible');
        els.ptrIndicator.style.transform = 'translateY(-60px)';
        return;
      }

      refreshing = true;
      els.ptrIndicator.classList.add('refreshing', 'visible');
      els.ptrIndicator.style.transform = 'translateY(14px)';
      els.ptrLabel.textContent = 'Refreshing...';
      try {
        await runForceRefresh();
      } finally {
        refreshing = false;
        els.ptrIndicator.classList.remove('refreshing', 'visible');
        els.ptrIndicator.style.transform = 'translateY(-60px)';
      }
    },
    { passive: true },
  );
}

// Keep --vvh synced with visualViewport so mobile keyboard resizes login cleanly without scroll
function syncVisualViewportHeight() {
  const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  document.documentElement.style.setProperty('--vvh', `${Math.round(h)}px`);
  if (!els.loginView.classList.contains('hidden')) {
    window.scrollTo(0, 0);
  }
}

syncVisualViewportHeight();
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncVisualViewportHeight);
}
window.addEventListener('resize', syncVisualViewportHeight);

setupPullToRefresh();
initAuthAndState();
