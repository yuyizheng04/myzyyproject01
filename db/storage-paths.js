const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(PROJECT_ROOT, 'data');
const DEFAULT_PAPERS_DIR = path.join(DATA_DIR, 'papers');
const DEFAULT_BANK_DATA_DIR = process.env.BANK_DATA_DIR
  ? path.resolve(process.env.BANK_DATA_DIR)
  : path.join(PROJECT_ROOT, 'bank-data');
const STORAGE_CONFIG_PATH = path.join(DATA_DIR, 'storage-config.json');
const DEFAULT_SYNC_CANDIDATES = [
  'F:\\tongbukongjian\\BaiduSyncdisk\\dianzitik'
];

function ensureDir(dir) {
  if (dir && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

ensureDir(DATA_DIR);
ensureDir(DEFAULT_PAPERS_DIR);

function readStorageConfig() {
  if (!fs.existsSync(STORAGE_CONFIG_PATH)) {
    // 若本机尚未创建配置文件，自动探测常见默认同步空间（存在且有效时直接默认启用）
    for (const candidate of DEFAULT_SYNC_CANDIDATES) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
          return { syncDir: path.resolve(candidate), updatedAt: '', autoDetected: true };
        }
      } catch (_) {}
    }
    return { syncDir: '' };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(STORAGE_CONFIG_PATH, 'utf8'));
    const syncDir = raw && typeof raw.syncDir === 'string' ? raw.syncDir.trim() : '';
    return {
      syncDir,
      updatedAt: raw && raw.updatedAt ? String(raw.updatedAt) : ''
    };
  } catch {
    return { syncDir: '' };
  }
}

function getConfiguredSyncDir() {
  const envDir = String(process.env.BANK_SYNC_DIR || '').trim();
  if (envDir) return path.resolve(envDir);
  const cfg = readStorageConfig();
  return cfg.syncDir ? path.resolve(cfg.syncDir) : '';
}

function isCustomSyncDir() {
  return Boolean(getConfiguredSyncDir());
}

function getBankDataDir() {
  const custom = getConfiguredSyncDir();
  return custom || DEFAULT_BANK_DATA_DIR;
}

function getBankImagesDir() {
  return path.join(getBankDataDir(), 'images');
}

function getSnapshotPath() {
  return path.join(getBankDataDir(), 'snapshot.json');
}

function getPapersDir() {
  const custom = getConfiguredSyncDir();
  return custom ? path.join(custom, 'papers') : DEFAULT_PAPERS_DIR;
}

function ensurePapersDir() {
  return ensureDir(getPapersDir());
}

function ensureBankSyncDirs() {
  const root = ensureDir(getBankDataDir());
  const images = ensureDir(getBankImagesDir());
  const papers = ensureDir(getPapersDir());
  return { root, images, papers };
}

/**
 * 定位试卷原始文件：优先查找当前配置的 papers 目录，若未命中则兜底查找项目默认 data/papers 目录。
 */
function resolvePaperFilePath(fileName) {
  const base = path.basename(String(fileName || '').trim());
  if (!base) return '';
  const primary = path.join(getPapersDir(), base);
  if (fs.existsSync(primary)) return primary;
  if (path.resolve(getPapersDir()) !== path.resolve(DEFAULT_PAPERS_DIR)) {
    const fallback = path.join(DEFAULT_PAPERS_DIR, base);
    if (fs.existsSync(fallback)) return fallback;
  }
  return '';
}

/**
 * 设置自定义同步空间目录（例如百度网盘同步目录 F:\tongbukongjian\BaiduSyncdisk\dianzitik）。
 * 传入空字符串可恢复为默认项目目录。
 */
function setConfiguredSyncDir(rawDir) {
  const trimmed = String(rawDir || '').trim().replace(/^["']|["']$/g, '').trim();
  if (!trimmed) {
    ensureDir(DATA_DIR);
    const payload = { syncDir: '', updatedAt: new Date().toISOString() };
    const tmp = `${STORAGE_CONFIG_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, STORAGE_CONFIG_PATH);
    return { syncDir: '', isCustom: false };
  }

  if (!path.isAbsolute(trimmed)) {
    throw new Error('请填写完整的绝对路径，例如：F:\\tongbukongjian\\BaiduSyncdisk\\dianzitik');
  }

  const resolved = path.resolve(trimmed);
  if (resolved.toLowerCase() === PROJECT_ROOT.toLowerCase() || resolved.toLowerCase() === DATA_DIR.toLowerCase()) {
    throw new Error('同步空间路径不能直接指向项目根目录或 data 目录，请指定独立的同步子文件夹');
  }

  // 创建目录并校验可写权限
  ensureDir(resolved);
  ensureDir(path.join(resolved, 'images'));
  ensureDir(path.join(resolved, 'papers'));
  const probe = path.join(resolved, `.write-test-${Date.now()}.tmp`);
  try {
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
  } catch (err) {
    throw new Error(`同步空间目录不可写（${resolved}）：${err.message}`);
  }

  ensureDir(DATA_DIR);
  const payload = { syncDir: resolved, updatedAt: new Date().toISOString() };
  const tmp = `${STORAGE_CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, STORAGE_CONFIG_PATH);

  return { syncDir: resolved, isCustom: true };
}

function getDirFileStats(dir) {
  if (!dir || !fs.existsSync(dir)) return { count: 0, bytes: 0 };
  let count = 0;
  let bytes = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name === '.gitkeep' || name.endsWith('.tmp')) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile()) {
          count++;
          bytes += st.size;
        }
      } catch (_) {}
    }
  } catch (_) {}
  return { count, bytes };
}

function getStoragePathsSnapshot() {
  const syncDir = getConfiguredSyncDir();
  const bankDataDir = getBankDataDir();
  const imagesDir = getBankImagesDir();
  const papersDir = getPapersDir();
  const snapshotPath = getSnapshotPath();
  return {
    syncDir,
    isCustomSyncDir: Boolean(syncDir),
    fromEnv: Boolean(String(process.env.BANK_SYNC_DIR || '').trim()),
    configPath: STORAGE_CONFIG_PATH,
    dataDir: DATA_DIR,
    defaultPapersDir: DEFAULT_PAPERS_DIR,
    defaultBankDataDir: DEFAULT_BANK_DATA_DIR,
    bankDataDir,
    imagesDir,
    papersDir,
    snapshotPath,
    imagesStats: getDirFileStats(imagesDir),
    papersStats: getDirFileStats(papersDir)
  };
}

module.exports = {
  PROJECT_ROOT,
  DATA_DIR,
  DEFAULT_PAPERS_DIR,
  DEFAULT_BANK_DATA_DIR,
  STORAGE_CONFIG_PATH,
  ensureDir,
  readStorageConfig,
  getConfiguredSyncDir,
  isCustomSyncDir,
  getBankDataDir,
  getBankImagesDir,
  getSnapshotPath,
  getPapersDir,
  ensurePapersDir,
  ensureBankSyncDirs,
  resolvePaperFilePath,
  setConfiguredSyncDir,
  getDirFileStats,
  getStoragePathsSnapshot
};
