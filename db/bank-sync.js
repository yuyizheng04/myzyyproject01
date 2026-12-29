const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db } = require('./database');
const {
  DEFAULT_PAPERS_DIR,
  ensureDir,
  getConfiguredSyncDir,
  isCustomSyncDir,
  getBankDataDir,
  getBankImagesDir,
  getSnapshotPath,
  getPapersDir,
  ensureBankSyncDirs,
  resolvePaperFilePath,
  getStoragePathsSnapshot
} = require('./storage-paths');

const SYNC_HASH_SETTING_KEY = 'bank_sync_hash';

const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg'
};

const EXT_TO_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml'
};

function safeParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function writeFileAtomic(targetPath, content) {
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  try {
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    // Windows 下百度网盘同步进程短暂占用目标文件时回退直接覆盖写入，避免同步报错
    try {
      fs.writeFileSync(targetPath, content, 'utf8');
    } finally {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
    }
  }
}

function saveDataUrlImage(dataUrl, imagesDir, referencedImages) {
  const raw = String(dataUrl || '').trim();
  if (!raw) return { file: '', inline: '' };

  const match = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/i);
  if (!match) {
    // Non-data-URL string (e.g. relative URL), preserve inline
    return { file: '', inline: raw };
  }

  const mime = match[1].toLowerCase();
  const ext = MIME_TO_EXT[mime] || 'png';
  const buf = Buffer.from(match[2], 'base64');
  const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
  const fileName = `${hash}.${ext}`;
  const fullPath = path.join(imagesDir, fileName);

  if (!fs.existsSync(fullPath)) {
    fs.writeFileSync(fullPath, buf);
  }
  referencedImages.add(fileName);
  return { file: `images/${fileName}`, inline: '' };
}

function loadDataUrlImage(imageFile, imagesDir, fallbackInline) {
  if (imageFile) {
    const safeName = path.basename(imageFile);
    const fullPath = path.join(imagesDir, safeName);
    if (fs.existsSync(fullPath)) {
      const ext = path.extname(safeName).slice(1).toLowerCase();
      const mime = EXT_TO_MIME[ext] || 'image/png';
      const buf = fs.readFileSync(fullPath);
      return `data:${mime};base64,${buf.toString('base64')}`;
    }
  }
  return fallbackInline || '';
}

function computePayloadHash(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function setLocalSyncHash(hash) {
  db.prepare(`
    INSERT INTO zt_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(SYNC_HASH_SETTING_KEY, hash);
}

function getLocalSyncHash() {
  const row = db.prepare('SELECT value FROM zt_settings WHERE key = ?').get(SYNC_HASH_SETTING_KEY);
  return row ? String(row.value || '') : '';
}

/**
 * 将现有本地原卷 PDF（来自旧目录与默认 data/papers）无损复制到目标同步空间 papers/ 目录。
 */
function migratePapersToDir(sourceDirs, targetPapersDir) {
  ensureDir(targetPapersDir);
  const targetResolved = path.resolve(targetPapersDir);
  const visitedSources = new Set();
  let copiedCount = 0;
  let skippedCount = 0;
  let copiedBytes = 0;

  for (const dir of sourceDirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    const srcResolved = path.resolve(dir);
    if (srcResolved.toLowerCase() === targetResolved.toLowerCase()) continue;
    if (visitedSources.has(srcResolved.toLowerCase())) continue;
    visitedSources.add(srcResolved.toLowerCase());

    for (const name of fs.readdirSync(srcResolved)) {
      if (name === '.gitkeep' || name.endsWith('.tmp')) continue;
      const srcFile = path.join(srcResolved, name);
      let srcStat;
      try { srcStat = fs.statSync(srcFile); } catch { continue; }
      if (!srcStat.isFile()) continue;

      const dstFile = path.join(targetResolved, name);
      if (fs.existsSync(dstFile)) {
        try {
          const dstStat = fs.statSync(dstFile);
          if (dstStat.size === srcStat.size) {
            skippedCount++;
            continue;
          }
        } catch (_) {}
      }
      fs.copyFileSync(srcFile, dstFile);
      copiedCount++;
      copiedBytes += srcStat.size;
    }
  }

  return { copiedCount, skippedCount, copiedBytes };
}

/**
 * 将 SQLite 中的题库数据（知识点、试卷元信息、原卷 PDF 关联、高清题目图与答案截图、题干/解析/题单）
 * 脱敏导出到当前配置的同步空间（如百度网盘同步目录或默认 bank-data/）。
 * 严格排除 zt_settings 中的 ai 密钥配置。
 */
function exportBankSnapshot() {
  const { images: imagesDir, papers: papersDir } = ensureBankSyncDirs();
  const snapshotPath = getSnapshotPath();
  const syncPapersEnabled = isCustomSyncDir();

  const referencedImages = new Set();

  const knowledgePoints = db.prepare(
    'SELECT id, name, subject, parent_id FROM zt_knowledge_points ORDER BY id ASC'
  ).all();

  const rawPapers = db.prepare(
    'SELECT id, title, year, subject, grade, page_count, source_name, source_type, file_path, created_at FROM zt_papers ORDER BY id ASC'
  ).all();

  let syncedPapersCopied = 0;
  const papers = rawPapers.map(p => {
    const baseFile = p.file_path ? path.basename(p.file_path) : '';
    if (syncPapersEnabled && baseFile) {
      const dstPath = path.join(papersDir, baseFile);
      if (!fs.existsSync(dstPath)) {
        const srcPath = resolvePaperFilePath(baseFile);
        if (srcPath && path.resolve(srcPath).toLowerCase() !== path.resolve(dstPath).toLowerCase()) {
          try {
            fs.copyFileSync(srcPath, dstPath);
            syncedPapersCopied++;
          } catch (_) {}
        }
      }
    }
    const item = {
      id: p.id,
      title: p.title,
      year: p.year,
      subject: p.subject,
      grade: p.grade,
      page_count: p.page_count,
      source_name: p.source_name,
      source_type: p.source_type,
      created_at: p.created_at
    };
    // 当启用独立同步空间（如百度网盘同步盘）时，同步原卷文件名以便多端自动关联 papers/ 中的原题 PDF
    if (syncPapersEnabled && baseFile) {
      item.file_path = baseFile;
    }
    return item;
  });

  const rawQuestions = db.prepare(
    `SELECT id, paper_id, subject, image, regions, text, answer, answer_image, answer_blocks,
            difficulty, question_type, knowledge, analysis, analysis_done, analyzed_at,
            content_blocks, sort_order, created_at
     FROM zt_questions ORDER BY id ASC`
  ).all();

  const questions = rawQuestions.map(q => {
    const imgRef = saveDataUrlImage(q.image, imagesDir, referencedImages);
    const ansImgRef = saveDataUrlImage(q.answer_image, imagesDir, referencedImages);
    const item = {
      id: q.id,
      paper_id: q.paper_id,
      subject: q.subject,
      image_file: imgRef.file,
      regions: safeParse(q.regions, []),
      text: q.text || '',
      answer: q.answer || '',
      answer_image_file: ansImgRef.file,
      answer_blocks: safeParse(q.answer_blocks, []),
      difficulty: q.difficulty,
      question_type: q.question_type,
      knowledge: safeParse(q.knowledge, []),
      analysis: q.analysis || '',
      analysis_done: q.analysis_done ? 1 : 0,
      analyzed_at: q.analyzed_at || '',
      content_blocks: safeParse(q.content_blocks, []),
      sort_order: q.sort_order,
      created_at: q.created_at
    };
    if (imgRef.inline) item.image_inline = imgRef.inline;
    if (ansImgRef.inline) item.answer_image_inline = ansImgRef.inline;
    return item;
  });

  // 清理 images/ 中不再被引用的旧裁剪图
  for (const fname of fs.readdirSync(imagesDir)) {
    if (fname === '.gitkeep' || fname.endsWith('.tmp')) continue;
    if (!referencedImages.has(fname)) {
      try { fs.unlinkSync(path.join(imagesDir, fname)); } catch (_) {}
    }
  }

  const basketRow = db.prepare("SELECT value FROM zt_settings WHERE key = 'export_basket'").get();
  const exportBasket = basketRow ? safeParse(basketRow.value, null) : null;

  const rawSets = db.prepare(
    'SELECT id, name, question_ids, export_opts, sort_order, created_at, updated_at FROM zt_question_sets ORDER BY sort_order ASC, updated_at DESC, id DESC'
  ).all();
  const questionSets = rawSets.map(s => ({
    id: s.id,
    name: s.name || '未命名题单',
    question_ids: safeParse(s.question_ids, []),
    export_opts: safeParse(s.export_opts, {}),
    sort_order: Number(s.sort_order) || 0,
    created_at: s.created_at,
    updated_at: s.updated_at
  }));

  const payload = {
    knowledge_points: knowledgePoints,
    papers,
    questions,
    export_basket: exportBasket,
    question_sets: questionSets
  };
  const contentHash = computePayloadHash(payload);

  // 如果快照内容完全未变化且文件已存在，避免无意义改写 exportedAt 触发重复同步
  if (fs.existsSync(snapshotPath)) {
    const existing = safeParse(fs.readFileSync(snapshotPath, 'utf8'), null);
    if (existing && existing.contentHash === contentHash) {
      setLocalSyncHash(contentHash);
      return {
        exported: false,
        unchanged: true,
        contentHash,
        bankDataDir: getBankDataDir(),
        papersDir,
        imagesDir,
        papersCount: papers.length,
        questionsCount: questions.length,
        questionSetsCount: questionSets.length,
        imagesCount: referencedImages.size,
        syncedPapersCopied
      };
    }
  }

  const snapshot = {
    version: 2,
    exportedAt: new Date().toISOString(),
    contentHash,
    ...payload
  };

  writeFileAtomic(snapshotPath, JSON.stringify(snapshot, null, 2) + '\n');
  setLocalSyncHash(contentHash);

  return {
    exported: true,
    unchanged: false,
    contentHash,
    bankDataDir: getBankDataDir(),
    papersDir,
    imagesDir,
    papersCount: papers.length,
    questionsCount: questions.length,
    questionSetsCount: questionSets.length,
    imagesCount: referencedImages.size,
    syncedPapersCopied
  };
}

/**
 * 从当前同步空间的 snapshot.json 恢复题库到本地 SQLite（绝不修改 zt_settings.ai 密钥配置）。
 * @param {{ force?: boolean }} opts
 */
function importBankSnapshot(opts = {}) {
  const snapshotPath = getSnapshotPath();
  const imagesDir = getBankImagesDir();

  if (!fs.existsSync(snapshotPath)) {
    return { imported: false, reason: 'no_snapshot', snapshotPath };
  }

  const snapshot = safeParse(fs.readFileSync(snapshotPath, 'utf8'), null);
  if (!snapshot || !Array.isArray(snapshot.questions) || !Array.isArray(snapshot.papers)) {
    return { imported: false, reason: 'invalid_snapshot', snapshotPath };
  }

  const payload = {
    knowledge_points: Array.isArray(snapshot.knowledge_points) ? snapshot.knowledge_points : [],
    papers: snapshot.papers,
    questions: snapshot.questions,
    export_basket: snapshot.export_basket ?? null,
    question_sets: Array.isArray(snapshot.question_sets) ? snapshot.question_sets : []
  };
  const snapshotHash = snapshot.contentHash || computePayloadHash(payload);
  const localHash = getLocalSyncHash();

  if (!opts.force && localHash && localHash === snapshotHash) {
    return { imported: false, reason: 'up_to_date', contentHash: snapshotHash };
  }

  // 保留本机已有原卷的 file_path 关联，并优先匹配同步空间 papers/ 中的原题 PDF
  const normalizeTitleKey = (s) => String(s || '').toLowerCase().replace(/[\s_\-—·()（）【】[\]]+/g, '');
  const localPaperFileMap = new Map();
  const localPaperTitleMap = new Map();
  for (const row of db.prepare('SELECT id, title, file_path FROM zt_papers').all()) {
    if (row.file_path && resolvePaperFilePath(row.file_path)) {
      const base = path.basename(row.file_path);
      localPaperFileMap.set(row.id, base);
      const tk = normalizeTitleKey(row.title);
      if (tk && !localPaperTitleMap.has(tk)) {
        localPaperTitleMap.set(tk, base);
      }
    }
  }

  let matchedPaperFiles = 0;

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM zt_questions').run();
    db.prepare('DELETE FROM zt_papers').run();
    db.prepare('DELETE FROM zt_knowledge_points').run();

    const insKp = db.prepare(`
      INSERT OR IGNORE INTO zt_knowledge_points (id, name, subject, parent_id)
      VALUES (?, ?, ?, ?)
    `);
    for (const kp of payload.knowledge_points) {
      insKp.run(kp.id, kp.name, kp.subject || '信息技术', kp.parent_id ?? null);
    }

    const insPaper = db.prepare(`
      INSERT INTO zt_papers (id, title, year, subject, grade, page_count, source_name, source_type, file_path, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const p of payload.papers) {
      const snapFile = p.file_path ? path.basename(p.file_path) : '';
      let resolvedFile = '';
      if (snapFile && resolvePaperFilePath(snapFile)) {
        resolvedFile = snapFile;
      } else if (localPaperFileMap.has(p.id)) {
        resolvedFile = localPaperFileMap.get(p.id);
      } else if (localPaperTitleMap.has(normalizeTitleKey(p.title))) {
        resolvedFile = localPaperTitleMap.get(normalizeTitleKey(p.title));
      } else if (snapFile) {
        // 即使同步盘中的 PDF 尚未下载到本地，仍保留文件名绑定，下载完成后自动生效
        resolvedFile = snapFile;
      }
      if (resolvedFile && resolvePaperFilePath(resolvedFile)) {
        matchedPaperFiles++;
      }

      insPaper.run(
        p.id,
        p.title || '未命名试卷',
        Number(p.year) || new Date().getFullYear(),
        p.subject || '信息技术',
        p.grade || '高三',
        Math.max(1, Number(p.page_count) || 1),
        p.source_name || '',
        p.source_type || 'pdf',
        resolvedFile,
        p.created_at || new Date().toISOString()
      );
    }

    const insQ = db.prepare(`
      INSERT INTO zt_questions (
        id, paper_id, subject, image, regions, text, answer, answer_image, answer_blocks,
        difficulty, question_type, knowledge, analysis, analysis_done, analyzed_at,
        content_blocks, sort_order, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const q of payload.questions) {
      const imgData = loadDataUrlImage(q.image_file, imagesDir, q.image_inline);
      const ansImgData = loadDataUrlImage(q.answer_image_file, imagesDir, q.answer_image_inline);
      insQ.run(
        q.id,
        q.paper_id ?? null,
        q.subject || '信息技术',
        imgData,
        JSON.stringify(Array.isArray(q.regions) ? q.regions : []),
        q.text || '',
        q.answer || '',
        ansImgData,
        JSON.stringify(Array.isArray(q.answer_blocks) ? q.answer_blocks : []),
        Math.max(1, Math.min(5, Number(q.difficulty) || 3)),
        q.question_type || '单选题',
        JSON.stringify(Array.isArray(q.knowledge) ? q.knowledge : []),
        q.analysis || '',
        q.analysis_done ? 1 : 0,
        q.analyzed_at || '',
        JSON.stringify(Array.isArray(q.content_blocks) ? q.content_blocks : []),
        Number(q.sort_order) || 0,
        q.created_at || new Date().toISOString()
      );
    }

    if (payload.export_basket && typeof payload.export_basket === 'object') {
      db.prepare(`
        INSERT INTO zt_settings (key, value) VALUES ('export_basket', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `).run(JSON.stringify(payload.export_basket));
    } else {
      db.prepare("DELETE FROM zt_settings WHERE key = 'export_basket'").run();
    }

    db.prepare('DELETE FROM zt_question_sets').run();
    const insSet = db.prepare(`
      INSERT INTO zt_question_sets (id, name, question_ids, export_opts, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of payload.question_sets) {
      const nowIso = new Date().toISOString();
      insSet.run(
        s.id,
        s.name || '未命名题单',
        JSON.stringify(Array.isArray(s.question_ids) ? s.question_ids : []),
        JSON.stringify(s.export_opts && typeof s.export_opts === 'object' ? s.export_opts : {}),
        Number(s.sort_order) || 0,
        s.created_at || nowIso,
        s.updated_at || s.created_at || nowIso
      );
    }

    setLocalSyncHash(snapshotHash);
  });

  // PRAGMA foreign_keys 必须在事务外切换才生效
  db.pragma('foreign_keys = OFF');
  try {
    tx();
  } finally {
    db.pragma('foreign_keys = ON');
  }

  return {
    imported: true,
    contentHash: snapshotHash,
    bankDataDir: getBankDataDir(),
    papersCount: payload.papers.length,
    matchedPaperFiles,
    questionsCount: payload.questions.length,
    questionSetsCount: payload.question_sets.length,
    knowledgeCount: payload.knowledge_points.length
  };
}

let lastCheckedSnapshotKey = '';

/**
 * 运行期轻量热同步检测：检查同步空间 snapshot.json 的 mtime/size（耗时 <0.1ms），
 * 若网盘客户端在后台同步入了其它电脑的新版本，自动热加载到本机 SQLite（保留本机 AI 密钥）。
 * @returns {boolean} 是否实际执行了热导入
 */
function syncBankIfUpdated() {
  try {
    const snapshotPath = getSnapshotPath();
    if (!fs.existsSync(snapshotPath)) return false;
    const st = fs.statSync(snapshotPath);
    const statKey = `${snapshotPath}|${st.mtimeMs}|${st.size}`;
    if (statKey === lastCheckedSnapshotKey) return false;
    lastCheckedSnapshotKey = statKey;
    const res = importBankSnapshot({ force: false });
    if (res.imported) {
      console.log(
        `[BankSync] 检测到同步空间有更新，已自动热同步：${res.papersCount} 份试卷、${res.questionsCount} 道试题、${res.questionSetsCount} 份题单。`
      );
      return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

/**
 * 服务启动时调用：若当前同步空间中存在 snapshot.json 且与本地同步哈希不一致，则自动导入。
 */
function syncBankOnStartup() {
  const snapshotPath = getSnapshotPath();
  if (!fs.existsSync(snapshotPath)) {
    return { action: 'none' };
  }
  try {
    const st = fs.statSync(snapshotPath);
    lastCheckedSnapshotKey = `${snapshotPath}|${st.mtimeMs}|${st.size}`;
  } catch (_) {}
  const res = importBankSnapshot({ force: false });
  if (res.imported) {
    console.log(
      `[BankSync] 已从同步空间 (${getBankDataDir()}) 自动导入题库：${res.papersCount} 份试卷（已匹配原卷 ${res.matchedPaperFiles} 份）、${res.questionsCount} 道试题、${res.knowledgeCount} 个知识点（已保留本地 AI 密钥配置）。`
    );
  }
  return res;
}

/**
 * 安全包装：在题库增删改路由完成后自动触发，失败仅打印日志，不影响接口响应。
 */
function safeExportBankSnapshot() {
  try {
    return exportBankSnapshot();
  } catch (err) {
    console.warn('[BankSync] 自动导出题库快照失败:', err.message);
    return null;
  }
}

function getBankSyncStatus() {
  const storage = getStoragePathsSnapshot();
  const hasSnapshot = fs.existsSync(storage.snapshotPath);
  const snapshot = hasSnapshot ? safeParse(fs.readFileSync(storage.snapshotPath, 'utf8'), null) : null;
  return {
    ...storage,
    hasSnapshot,
    exportedAt: snapshot ? snapshot.exportedAt : null,
    snapshotHash: snapshot ? snapshot.contentHash : null,
    localSyncHash: getLocalSyncHash(),
    inSync: Boolean(snapshot && snapshot.contentHash && snapshot.contentHash === getLocalSyncHash()),
    papersCount: snapshot && Array.isArray(snapshot.papers) ? snapshot.papers.length : 0,
    questionsCount: snapshot && Array.isArray(snapshot.questions) ? snapshot.questions.length : 0,
    questionSetsCount: snapshot && Array.isArray(snapshot.question_sets) ? snapshot.question_sets.length : 0
  };
}

if (require.main === module) {
  const cmd = (process.argv[2] || 'export').toLowerCase();
  if (cmd === 'export') {
    const res = exportBankSnapshot();
    console.log('[BankSync] Export done:', JSON.stringify(res));
  } else if (cmd === 'import') {
    const force = process.argv.includes('--force');
    const res = importBankSnapshot({ force });
    console.log('[BankSync] Import done:', JSON.stringify(res));
  } else if (cmd === 'status') {
    console.log(JSON.stringify(getBankSyncStatus(), null, 2));
  } else {
    console.error('Usage: node db/bank-sync.js [export|import [--force]|status]');
    process.exit(1);
  }
}

module.exports = {
  getBankDataDir,
  getBankImagesDir,
  getSnapshotPath,
  getPapersDir,
  getConfiguredSyncDir,
  isCustomSyncDir,
  DEFAULT_PAPERS_DIR,
  migratePapersToDir,
  exportBankSnapshot,
  importBankSnapshot,
  syncBankOnStartup,
  syncBankIfUpdated,
  safeExportBankSnapshot,
  getBankSyncStatus
};
