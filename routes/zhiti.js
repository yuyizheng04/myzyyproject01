const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const {
  Document,
  Packer,
  Paragraph,
  TextRun,
  ImageRun,
  AlignmentType,
  HeadingLevel,
  PageBreak,
  BorderStyle,
  UnderlineType,
  Table,
  TableRow,
  TableCell,
  WidthType
} = require('docx');
const { db, DB_PATH, getPapersDir, ensurePapersDir, resolvePaperFilePath } = require('../db/database');
const { seedZhiti, DEFAULT_AI_SETTINGS } = require('../db/zhiti-seed');
const {
  DEFAULT_PAPERS_DIR,
  setConfiguredSyncDir,
  getStoragePathsSnapshot
} = require('../db/storage-paths');
const {
  migratePapersToDir,
  safeExportBankSnapshot,
  exportBankSnapshot,
  importBankSnapshot,
  syncBankIfUpdated,
  getBankSyncStatus
} = require('../db/bank-sync');

const router = express.Router();

// 轻量题库列表内存缓存（避免每次点击智能题库都扫描 SQLite 中上百 MB 的原图溢出页）
let liteQuestionsCache = null;
let liteQuestionsDataVersion = -1;

function invalidateLiteQuestionsCache() {
  liteQuestionsCache = null;
  liteQuestionsDataVersion = -1;
}

function getLiteQuestionsCache() {
  const curVer = Number(db.pragma('data_version', { simple: true })) || 0;
  if (liteQuestionsCache && liteQuestionsDataVersion === curVer) {
    return liteQuestionsCache;
  }
  const rows = db.prepare(`
    SELECT
      q.id, q.paper_id, q.subject,
      '' AS image,
      CASE WHEN LENGTH(COALESCE(q.image, '')) > 0 THEN 1 ELSE 0 END AS has_image,
      CASE WHEN LENGTH(COALESCE(q.image, '')) > 0 THEN CAST(LENGTH(q.image) AS TEXT) || '-' || SUBSTR(q.image, -16) ELSE '' END AS image_sig,
      q.regions, q.text, q.answer,
      '' AS answer_image,
      CASE WHEN LENGTH(COALESCE(q.answer_image, '')) > 0 THEN 1 ELSE 0 END AS has_answer_image,
      CASE WHEN LENGTH(COALESCE(q.answer_image, '')) > 0 THEN CAST(LENGTH(q.answer_image) AS TEXT) || '-' || SUBSTR(q.answer_image, -16) ELSE '' END AS answer_image_sig,
      q.answer_blocks, q.difficulty, q.question_type, q.knowledge,
      q.analysis, q.analysis_done, q.analyzed_at, q.content_blocks, q.sort_order, q.created_at,
      p.title AS paper_title, p.year AS paper_year, p.grade AS paper_grade
    FROM zt_questions q
    LEFT JOIN zt_papers p ON q.paper_id = p.id
    ORDER BY q.id DESC
  `).all().map(formatQuestionRow);
  liteQuestionsCache = rows;
  liteQuestionsDataVersion = curVer;
  return rows;
}

// 任何写操作完成后自动失效轻量缓存（只读批量取图接口除外）；读核心列表前自动检测同步空间热更新
router.use((req, res, next) => {
  if (req.method === 'GET' && (req.path === '/questions' || req.path === '/papers' || req.path === '/sets' || req.path === '/settings')) {
    if (syncBankIfUpdated()) {
      invalidateLiteQuestionsCache();
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' && req.path !== '/questions/images') {
    const onDone = () => invalidateLiteQuestionsCache();
    res.on('finish', onDone);
  }
  next();
});

// 启动后异步预热轻量缓存，确保首次打开智能题库即毫秒级响应
setImmediate(() => {
  try { getLiteQuestionsCache(); } catch (_) {}
});

// Multer storage for uploaded PDF / DOCX / Image papers（动态指向当前同步空间的 papers/ 目录）
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      cb(null, ensurePapersDir());
    } catch (err) {
      cb(err);
    }
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.pdf';
    const safeName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
    cb(null, safeName);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 120 * 1024 * 1024 }
});

function safeParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function getAiConfig(override) {
  const row = db.prepare('SELECT value FROM zt_settings WHERE key = ?').get('ai');
  const saved = row ? safeParse(row.value, DEFAULT_AI_SETTINGS) : DEFAULT_AI_SETTINGS;
  const merged = { ...DEFAULT_AI_SETTINGS, ...saved, ...(override || {}) };
  if (!merged.apiKey && process.env.AI_API_KEY) {
    merged.apiKey = process.env.AI_API_KEY;
  }
  return merged;
}

function stripFence(text) {
  return String(text || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
}

/** 仅剥离最外层包裹整段回复的 ```markdown / ``` 围栏，完整保留内部 ```python 代码块与缩进 */
function stripOuterMarkdownFence(text) {
  const s = String(text || '').trim();
  const m = s.match(/^```(?:markdown|md)?\r?\n([\s\S]*?)\r?\n```$/i);
  return m ? m[1].trim() : s;
}

/** 紧缩 AI 识别后的选择题选项排版：去掉选项间空行及选项中多余空格，完整保留代码块缩进 */
function compactRecognizedMarkdown(text) {
  const blocks = [];
  let src = String(text || '').replace(/\r\n/g, '\n');
  src = src.replace(/```[a-zA-Z0-9_-]*\n[\s\S]*?```/g, (m) => {
    const idx = blocks.length;
    blocks.push(m);
    return `@@KEEP_CODE_${idx}@@`;
  });

  // 将 AI 偶尔输出的 HTML 空白实体（如 &emsp; / &nbsp;）归一化为标准空格
  src = src
    .replace(/&emsp;?(?![a-zA-Z])/gi, '\u3000')
    .replace(/&ensp;?(?![a-zA-Z])/gi, ' ')
    .replace(/&nbsp;?(?![a-zA-Z])/gi, ' ');

  // 去掉选项之间（B/C/D 之前）的空行，但保留题干与选项 A 之间的一个空行
  src = src.replace(/\n[ \t]*\n+(?=[ \t]*(?:[（(]?[B-Db-d][)）]|[B-Db-d][.、．]))/g, '\n');
  src = src.replace(/([^\n])\n(?=[ \t]*(?:[（(]?A[)）]|A[.、．]))/g, '$1\n\n');
  // 清理选项行内中文与字母/数字之间的多余空格，以及 "A. 内容" 的多余空格
  src = src.split('\n').map(line => {
    if (/^[ \t]*(?:[（(]?[A-D][)）]|[A-D][.、．])/.test(line)) {
      return line
        .replace(/^([ \t]*(?:[（(]?[A-D][)）]|[A-D][.、．]))[ \t]+/, '$1')
        .replace(/([\u4e00-\u9fff])[ \t]+([A-Za-z0-9$])/g, '$1$2')
        .replace(/([A-Za-z0-9$])[ \t]+([\u4e00-\u9fff])/g, '$1$2');
    }
    return line;
  }).join('\n');
  // 压缩连续 2 个以上空行
  src = src.replace(/\n{3,}/g, '\n\n').trim();

  return src.replace(/@@KEEP_CODE_(\d+)@@/g, (_, i) => blocks[Number(i)] || '');
}

function computeImageSig(dataUrl) {
  const s = String(dataUrl || '');
  if (!s) return '';
  return `${s.length}-${s.slice(-16).replace(/[^a-zA-Z0-9]/g, '')}`;
}

function sendDataUrlAsImage(res, dataUrl, hasVersion) {
  const m = String(dataUrl || '').match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.+)$/i);
  if (!m) return res.status(404).end();
  const mime = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
  const buf = Buffer.from(m[2], 'base64');
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', hasVersion ? 'public, max-age=86400' : 'private, max-age=60');
  return res.send(buf);
}

function formatQuestionRow(row) {
  if (!row) return null;
  const imgStr = row.image || '';
  const ansImgStr = row.answer_image || '';
  return {
    ...row,
    has_image: row.has_image !== undefined ? Boolean(row.has_image) : Boolean(imgStr),
    has_answer_image: row.has_answer_image !== undefined ? Boolean(row.has_answer_image) : Boolean(ansImgStr),
    image_sig: row.image_sig !== undefined ? String(row.image_sig || '') : computeImageSig(imgStr),
    answer_image_sig: row.answer_image_sig !== undefined ? String(row.answer_image_sig || '') : computeImageSig(ansImgStr),
    analysis_done: Boolean(row.analysis_done),
    analyzed_at: row.analyzed_at || '',
    regions: safeParse(row.regions, []),
    knowledge: safeParse(row.knowledge, []),
    answer_blocks: safeParse(row.answer_blocks, []),
    content_blocks: safeParse(row.content_blocks, [])
  };
}

// ==================== AI OpenAI-Compatible Proxy Helper ====================
async function callAiChat(config, messages, opts = {}) {
  if (!config.apiKey || !config.apiKey.trim()) {
    throw new Error('尚未配置 API 密钥，请先在「智能题库 → AI 设置」中填写 DeepSeek / 通义千问或 OpenAI 兼容接口密钥');
  }
  const baseUrl = String(config.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('尚未配置 AI 接口地址 Base URL');
  }
  const timeoutMs = opts.timeoutMs || 90000;
  const usedModel = opts.model || config.model;
  const needStream = /omni|qwq/i.test(usedModel);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const reqBody = {
      model: usedModel,
      messages,
      temperature: opts.temperature ?? Number(config.temperature ?? 0.3),
      max_tokens: Math.max(2048, opts.maxTokens || 4096),
      stream: needStream
    };
    // 视觉 OCR 转录类任务关闭千问/百炼深度思考，避免思考耗尽 90s 超时
    if (opts.disableThinking && /dashscope|qwen/i.test(`${baseUrl} ${usedModel}`)) {
      reqBody.enable_thinking = false;
    }
    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`
      },
      body: JSON.stringify(reqBody),
      signal: controller.signal
    });

    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      if (resp.status === 401) throw new Error('API 密钥无效（401），请检查密钥是否正确');
      if (resp.status === 403) {
        throw new Error(`模型「${usedModel}」无访问权限（403 Model.AccessDenied）：请检查百炼业务空间是否已授权该模型，或改用已授权的视觉模型（如 qwen-vl-plus / qwen-vl-max）`);
      }
      if (resp.status === 429) throw new Error('AI 接口调用频率或额度受限（429），请稍后再试');
      throw new Error(`AI 接口返回 ${resp.status}（模型 ${usedModel}）：${detail.slice(0, 180)}`);
    }

    if (needStream) {
      let combined = '';
      let reasoning = '';
      if (resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let doneStream = false;
        while (!doneStream) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (!payload) continue;
            if (payload === '[DONE]') { doneStream = true; break; }
            try {
              const chunk = JSON.parse(payload);
              const delta = chunk?.choices?.[0]?.delta;
              if (typeof delta?.content === 'string') combined += delta.content;
              if (typeof delta?.reasoning_content === 'string') reasoning += delta.reasoning_content;
            } catch (_) {}
          }
        }
        try { await reader.cancel(); } catch (_) {}
      } else {
        const rawSse = await resp.text();
        for (const line of rawSse.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const chunk = JSON.parse(payload);
            const delta = chunk?.choices?.[0]?.delta;
            if (typeof delta?.content === 'string') combined += delta.content;
            if (typeof delta?.reasoning_content === 'string') reasoning += delta.reasoning_content;
          } catch (_) {}
        }
      }
      const finalOut = (combined.trim() || reasoning.trim());
      if (!finalOut) throw new Error(`模型「${usedModel}」流式接口未返回有效文本内容`);
      return finalOut;
    }

    const data = await resp.json();
    const choice = data?.choices?.[0];
    const msg = choice?.message || {};
    const raw = msg.content;
    let content = typeof raw === 'string'
      ? raw
      : Array.isArray(raw)
        ? raw.map(p => (typeof p === 'string' ? p : p?.text || '')).join('')
        : '';

    if (!content.trim() && typeof msg.reasoning_content === 'string' && msg.reasoning_content.trim()) {
      content = msg.reasoning_content;
    }

    if (!content.trim()) {
      console.warn('[ZhiTi AI] Empty content response:', JSON.stringify({ model: usedModel, finish_reason: choice?.finish_reason, messageKeys: Object.keys(msg) }));
      throw new Error(`模型「${usedModel}」返回空内容（finish_reason=${choice?.finish_reason || 'unknown'}），若为深度思考模型请重试或改用 qwen-plus`);
    }
    return content.trim();
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`AI 接口响应超时（${Math.round(timeoutMs / 1000)} 秒），请重试`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function blocksToMarkdownText(blocks) {
  if (!Array.isArray(blocks)) return '';
  const lines = [];
  for (const b of blocks) {
    if (b.type === 'line' && Array.isArray(b.runs)) {
      const lineStr = b.runs.map(r => (r.type === 'math' ? `$${r.latex || ''}$` : (r.text || ''))).join('');
      if (lineStr.trim()) lines.push(lineStr);
    } else if (b.type === 'math' && b.latex) {
      lines.push(`$$${b.latex}$$`);
    } else if (b.type === 'image') {
      lines.push('[图示]');
    }
  }
  return lines.join('\n');
}

/** 根据题干结构智能推断题型，避免把多小题综合大题/非选择题误标为「单选题」 */
function inferQuestionTypeFromText(text, currentType = '单选题') {
  const cur = String(currentType || '单选题').trim() || '单选题';
  const raw = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return cur;

  // 仅当当前题型为默认「单选题」或空时自动纠偏，尊重用户手动指定的其他题型
  if (cur !== '单选题') return cur;

  const noImg = raw.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  const noCode = noImg.replace(/```[\s\S]*?```/g, '');
  const lines = noCode.split('\n');

  const optALines = [];
  lines.forEach((line, idx) => {
    if (/^\s*(?:[（(]?A[)）]|A[.、．])\s*\S/.test(line)) optALines.push(idx);
  });
  const optACount = optALines.length;
  const firstOptA = optACount > 0 ? optALines[0] : -1;

  // 1. 多组 A/B/C/D 选项（一材多题或含多个选择小题的综合大题） -> 综合题
  if (optACount >= 2) return '综合题';

  // 2. 明确包含「非选择题」或「阅读下列材料，回答第 X 至 Y 题」 -> 综合题
  if (/非选择题|阅读下列材料[^。\n]{0,12}回答第\s*\d+\s*[至\-~—]\s*\d+\s*题/.test(noCode)) {
    return '综合题';
  }

  // 3. 含 ≥2 个括号小题 (1)、(2)... 且并非全部位于唯一单选题选项 A 之前（保护程序填空单选） -> 综合题
  const nonOptLines = lines
    .map((line, idx) => ({ line, idx }))
    .filter(({ line }) => !/^\s*(?:[（(]?[A-D][)）]|[A-D][.、．])\s*/.test(line));
  const parenHits = [];
  const parenSeen = new Set();
  for (const { line, idx } of nonOptLines) {
    const re = /[（(](\d{1,2})[)）]/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 20 && !parenSeen.has(n)) {
        parenSeen.add(n);
        parenHits.push({ n, idx });
      }
    }
  }
  if (parenHits.length >= 2 && parenSeen.has(1) && parenSeen.has(2)) {
    const allBeforeOnlyChoice = optACount === 1 && parenHits.every(h => h.idx < firstOptA);
    if (!allBeforeOnlyChoice) return '综合题';
  }

  // 4. 含 ≥2 个行首数字小题 1.、2.... 且并非全部位于唯一单选题选项 A 之前 -> 综合题
  const dotHits = [];
  const dotSeen = new Set();
  lines.forEach((line, idx) => {
    const m = line.match(/^\s*(\d{1,2})\s*[.、．]\s*(\S)/);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 60 && !dotSeen.has(n)) {
        dotSeen.add(n);
        dotHits.push({ n, idx });
      }
    }
  });
  if (dotHits.length >= 2) {
    const allBeforeOnlyChoice = optACount === 1 && dotHits.every(h => h.idx < firstOptA);
    if (!allBeforeOnlyChoice) return '综合题';
  }

  // 5. 唯一一组选项且题干标明多选 -> 多选题
  if (optACount === 1 && /[（(]?\s*多选|多项选择|全部选对/.test(noCode)) {
    return '多选题';
  }

  // 6. 无选项且明确要求代码/文字填空（不含“下列...是”这类图文选择题） -> 填空题
  if (
    optACount === 0 &&
    /请在划线处填入|请补全|处应填入/.test(noCode) &&
    !/下列.{0,20}(?:是|为|的是|合理|正确|不正确|不合理|相符|不同)/.test(noCode)
  ) {
    return '填空题';
  }

  return cur;
}

// ==================== 1. 试卷导入与管理 ====================
function decoratePaperRow(p) {
  if (!p) return p;
  const hasFile = Boolean(p.file_path && resolvePaperFilePath(p.file_path));
  return {
    ...p,
    file_path: hasFile ? p.file_path : '',
    has_file: hasFile
  };
}

router.get('/papers', (req, res) => {
  const papers = db.prepare(`
    SELECT
      p.*,
      (SELECT COUNT(*) FROM zt_questions q WHERE q.paper_id = p.id) AS question_count
    FROM zt_papers p
    ORDER BY p.created_at DESC, p.id DESC
  `).all().map(decoratePaperRow);
  res.json({ papers });
});

router.post('/papers', upload.single('file'), (req, res) => {
  try {
    const body = req.body || {};
    const title = (body.title || '').trim() || (req.file ? path.parse(req.file.originalname).name : '未命名试卷');
    const year = Number(body.year) || new Date().getFullYear();
    const subject = (body.subject || '信息技术').trim();
    const grade = (body.grade || '高三').trim();
    const pageCount = Math.max(1, Number(body.page_count) || 1);

    let sourceType = (body.source_type || '').trim().toLowerCase();
    const origName = req.file ? Buffer.from(req.file.originalname, 'latin1').toString('utf8') : '';
    if (!sourceType && origName) {
      if (/\.docx$/i.test(origName)) sourceType = 'docx';
      else if (/\.(png|jpe?g|webp|bmp)$/i.test(origName)) sourceType = 'image';
      else sourceType = 'pdf';
    }
    if (!sourceType) sourceType = 'pdf';

    const filePath = req.file ? req.file.filename : '';

    const info = db.prepare(`
      INSERT INTO zt_papers (title, year, subject, grade, page_count, source_name, source_type, file_path)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(title, year, subject, grade, pageCount, origName, sourceType, filePath);

    const paper = decoratePaperRow(db.prepare('SELECT *, 0 AS question_count FROM zt_papers WHERE id = ?').get(info.lastInsertRowid));
    safeExportBankSnapshot();
    res.status(201).json({ paper });
  } catch (err) {
    res.status(500).json({ error: '导入试卷失败：' + err.message });
  }
});

// 为已有试卷记录匹配/重新绑定本地原始试卷文件（不新建重复试卷，完整保留已切题关联）
router.post('/papers/:id/attach', upload.single('file'), (req, res) => {
  const cleanupUploaded = () => {
    if (req.file && req.file.path && fs.existsSync(req.file.path)) {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
    } else if (req.file && req.file.filename) {
      const fp = resolvePaperFilePath(req.file.filename);
      if (fp) {
        try { fs.unlinkSync(fp); } catch (_) {}
      }
    }
  };
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM zt_papers WHERE id = ?').get(id);
    if (!existing) {
      cleanupUploaded();
      return res.status(404).json({ error: '试卷不存在' });
    }
    if (!req.file) {
      return res.status(400).json({ error: '请选择要匹配的本地试卷文件' });
    }

    const body = req.body || {};
    const origName = Buffer.from(req.file.originalname || '', 'latin1').toString('utf8');
    let sourceType = (body.source_type || '').trim().toLowerCase();
    if (!sourceType && origName) {
      if (/\.docx$/i.test(origName)) sourceType = 'docx';
      else if (/\.(png|jpe?g|webp|bmp)$/i.test(origName)) sourceType = 'image';
      else sourceType = 'pdf';
    }
    if (!sourceType) sourceType = existing.source_type || 'pdf';

    const incomingPages = Number(body.page_count);
    const pageCount = Number.isFinite(incomingPages) && incomingPages >= 1
      ? Math.round(incomingPages)
      : Math.max(1, Number(existing.page_count) || 1);

    const oldFilePath = existing.file_path || '';
    const newFilePath = req.file.filename;

    db.prepare(`
      UPDATE zt_papers
      SET file_path = ?, source_name = ?, source_type = ?, page_count = ?
      WHERE id = ?
    `).run(newFilePath, origName || existing.source_name || '', sourceType, pageCount, id);

    // 若旧本地文件存在且无其它试卷引用，则安全清理
    if (oldFilePath && oldFilePath !== newFilePath) {
      const refCount = db.prepare('SELECT COUNT(*) AS c FROM zt_papers WHERE file_path = ?').get(oldFilePath).c;
      if (refCount === 0) {
        const oldFull = resolvePaperFilePath(oldFilePath);
        if (oldFull) {
          try { fs.unlinkSync(oldFull); } catch (_) {}
        }
      }
    }

    const paper = decoratePaperRow(db.prepare(`
      SELECT p.*, (SELECT COUNT(*) FROM zt_questions q WHERE q.paper_id = p.id) AS question_count
      FROM zt_papers p WHERE p.id = ?
    `).get(id));
    safeExportBankSnapshot();
    res.json({ paper });
  } catch (err) {
    cleanupUploaded();
    res.status(500).json({ error: '匹配本地试卷失败：' + err.message });
  }
});

router.get('/papers/:id/file', (req, res) => {
  const paper = db.prepare('SELECT * FROM zt_papers WHERE id = ?').get(Number(req.params.id));
  if (!paper || !paper.file_path) {
    return res.status(404).json({ error: '未找到该试卷的本地原始文件' });
  }
  const fullPath = resolvePaperFilePath(paper.file_path);
  if (!fullPath) {
    return res.status(404).json({ error: '原始试卷文件不存在或已被移除' });
  }
  res.sendFile(fullPath);
});

router.patch('/papers/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM zt_papers WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: '试卷不存在' });

  const b = req.body || {};
  db.prepare(`
    UPDATE zt_papers
    SET title = ?, year = ?, subject = ?, grade = ?, page_count = ?
    WHERE id = ?
  `).run(
    (b.title ?? existing.title).trim(),
    Number(b.year ?? existing.year),
    (b.subject ?? existing.subject).trim(),
    (b.grade ?? existing.grade).trim(),
    Math.max(1, Number(b.page_count ?? existing.page_count)),
    id
  );
  const paper = db.prepare(`
    SELECT p.*, (SELECT COUNT(*) FROM zt_questions q WHERE q.paper_id = p.id) AS question_count
    FROM zt_papers p WHERE p.id = ?
  `).get(id);
  safeExportBankSnapshot();
  res.json({ paper });
});

router.delete('/papers/:id', (req, res) => {
  const id = Number(req.params.id);
  const paper = db.prepare('SELECT * FROM zt_papers WHERE id = ?').get(id);
  if (!paper) return res.status(404).json({ error: '试卷不存在' });

  if (req.query.deleteQuestions === '1') {
    db.prepare('DELETE FROM zt_questions WHERE paper_id = ?').run(id);
  }
  db.prepare('DELETE FROM zt_papers WHERE id = ?').run(id);
  if (paper.file_path) {
    const curFull = path.join(getPapersDir(), path.basename(paper.file_path));
    if (fs.existsSync(curFull)) {
      try { fs.unlinkSync(curFull); } catch (_) {}
    }
  }
  safeExportBankSnapshot();
  res.json({ deleted: true });
});

// ==================== 2. 智能题库 CRUD 与多维筛选 ====================
router.get('/questions', (req, res) => {
  const { q, subject, year, grade, question_type, difficulty, paper_id, knowledge, unrecognized } = req.query;

  if (req.query.lite === '1') {
    let rows = getLiteQuestionsCache();
    if (subject && subject !== '全部') {
      rows = rows.filter(r => r.subject === subject);
    }
    if (question_type && question_type !== '全部') {
      rows = rows.filter(r => r.question_type === question_type);
    }
    if (difficulty && difficulty !== '全部') {
      const d = Number(difficulty);
      rows = rows.filter(r => Number(r.difficulty) === d);
    }
    if (paper_id && paper_id !== '全部') {
      const pid = Number(paper_id);
      rows = rows.filter(r => Number(r.paper_id) === pid);
    }
    if (year && year !== '全部') {
      const y = Number(year);
      rows = rows.filter(r => Number(r.paper_year) === y);
    }
    if (grade && grade !== '全部') {
      rows = rows.filter(r => r.paper_grade === grade);
    }
    if (unrecognized === '1') {
      rows = rows.filter(r => !String(r.text || '').trim() && r.has_image);
    }
    if (req.query.unanalyzed === '1') {
      rows = rows.filter(r => !r.analysis_done || !String(r.analysis || '').trim());
    }
    if (knowledge && knowledge !== '全部') {
      rows = rows.filter(r => Array.isArray(r.knowledge) && r.knowledge.includes(knowledge));
    }
    if (q && q.trim()) {
      const kw = q.trim().toLowerCase();
      rows = rows.filter(r =>
        String(r.text || '').toLowerCase().includes(kw) ||
        String(r.answer || '').toLowerCase().includes(kw) ||
        String(r.analysis || '').toLowerCase().includes(kw) ||
        (Array.isArray(r.knowledge) && r.knowledge.some(k => String(k || '').toLowerCase().includes(kw))) ||
        String(r.paper_title || '').toLowerCase().includes(kw)
      );
    }
    return res.json({ questions: rows });
  }

  const where = [];
  const params = [];

  if (subject && subject !== '全部') {
    where.push('q.subject = ?');
    params.push(subject);
  }
  if (question_type && question_type !== '全部') {
    where.push('q.question_type = ?');
    params.push(question_type);
  }
  if (difficulty && difficulty !== '全部') {
    where.push('q.difficulty = ?');
    params.push(Number(difficulty));
  }
  if (paper_id && paper_id !== '全部') {
    where.push('q.paper_id = ?');
    params.push(Number(paper_id));
  }
  if (year && year !== '全部') {
    where.push('p.year = ?');
    params.push(Number(year));
  }
  if (grade && grade !== '全部') {
    where.push('p.grade = ?');
    params.push(grade);
  }
  if (unrecognized === '1') {
    where.push("(TRIM(q.text) = '' AND q.image != '')");
  }
  if (req.query.unanalyzed === '1') {
    where.push('(q.analysis_done = 0 OR TRIM(q.analysis) = \'\')');
  }
  if (knowledge && knowledge !== '全部') {
    where.push('q.knowledge LIKE ?');
    params.push(`%"${knowledge}"%`);
  }
  if (q && q.trim()) {
    const like = `%${q.trim()}%`;
    where.push('(q.text LIKE ? OR q.answer LIKE ? OR q.analysis LIKE ? OR q.knowledge LIKE ? OR p.title LIKE ?)');
    params.push(like, like, like, like, like);
  }

  const sql = `
    SELECT q.*, p.title AS paper_title, p.year AS paper_year, p.grade AS paper_grade
    FROM zt_questions q
    LEFT JOIN zt_papers p ON q.paper_id = p.id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY q.id DESC
  `;
  const rows = db.prepare(sql).all(...params).map(formatQuestionRow);
  res.json({ questions: rows });
});

router.post('/questions/images', (req, res) => {
  const rawIds = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
  const ids = [...new Set(rawIds.map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!ids.length) return res.json({ images: {} });
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id, image, answer_image FROM zt_questions WHERE id IN (${placeholders})`).all(...ids);
  const images = {};
  for (const r of rows) {
    images[r.id] = {
      image: r.image || '',
      answer_image: r.answer_image || ''
    };
  }
  res.json({ images });
});

router.get('/questions/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare(`
    SELECT q.*, p.title AS paper_title, p.year AS paper_year, p.grade AS paper_grade
    FROM zt_questions q
    LEFT JOIN zt_papers p ON q.paper_id = p.id
    WHERE q.id = ?
  `).get(id);
  if (!row) return res.status(404).json({ error: '题目不存在' });
  res.json({ question: formatQuestionRow(row) });
});

router.get('/questions/:id/image', (req, res) => {
  const row = db.prepare('SELECT image FROM zt_questions WHERE id = ?').get(Number(req.params.id));
  if (!row || !row.image) return res.status(404).end();
  return sendDataUrlAsImage(res, row.image, Boolean(req.query.v));
});

router.get('/questions/:id/answer-image', (req, res) => {
  const row = db.prepare('SELECT answer_image FROM zt_questions WHERE id = ?').get(Number(req.params.id));
  if (!row || !row.answer_image) return res.status(404).end();
  return sendDataUrlAsImage(res, row.answer_image, Boolean(req.query.v));
});

router.post('/questions', (req, res) => {
  const b = req.body || {};
  const paperId = b.paper_id ? Number(b.paper_id) : null;
  let subject = (b.subject || '').trim();
  if (!subject && paperId) {
    const p = db.prepare('SELECT subject FROM zt_papers WHERE id = ?').get(paperId);
    if (p) subject = p.subject;
  }
  if (!subject) subject = '信息技术';

  const knowledgeArr = Array.isArray(b.knowledge) ? b.knowledge : [];
  const regionsArr = Array.isArray(b.regions) ? b.regions : [];
  const answerBlocksArr = Array.isArray(b.answer_blocks) ? b.answer_blocks : [];
  const contentBlocksArr = Array.isArray(b.content_blocks) ? b.content_blocks : [];

  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM zt_questions').get().m;

  const analysisStr = b.analysis || '';
  const analysisDone = b.analysis_done !== undefined ? (b.analysis_done ? 1 : 0) : (analysisStr.trim() ? 1 : 0);
  const analyzedAt = analysisDone ? (b.analyzed_at || new Date().toISOString()) : '';

  const resolvedQuestionType = inferQuestionTypeFromText(b.text || '', (b.question_type || '单选题').trim());

  const info = db.prepare(`
    INSERT INTO zt_questions (
      paper_id, subject, image, regions, text, answer, answer_image, answer_blocks,
      difficulty, question_type, knowledge, analysis, analysis_done, analyzed_at, content_blocks, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    paperId,
    subject,
    b.image || '',
    JSON.stringify(regionsArr),
    b.text || '',
    b.answer || '',
    b.answer_image || '',
    JSON.stringify(answerBlocksArr),
    Math.max(1, Math.min(5, Number(b.difficulty) || 3)),
    resolvedQuestionType,
    JSON.stringify(knowledgeArr),
    analysisStr,
    analysisDone,
    analyzedAt,
    JSON.stringify(contentBlocksArr),
    maxOrder + 1
  );

  // 自动沉淀新知识点
  const insKp = db.prepare('INSERT OR IGNORE INTO zt_knowledge_points (name, subject) VALUES (?, ?)');
  knowledgeArr.forEach(k => {
    if (String(k).trim()) insKp.run(String(k).trim(), subject);
  });

  const row = db.prepare(`
    SELECT q.*, p.title AS paper_title, p.year AS paper_year, p.grade AS paper_grade
    FROM zt_questions q LEFT JOIN zt_papers p ON q.paper_id = p.id
    WHERE q.id = ?
  `).get(info.lastInsertRowid);
  safeExportBankSnapshot();
  res.status(201).json({ question: formatQuestionRow(row) });
});

router.patch('/questions/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM zt_questions WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: '题目不存在' });

  const b = req.body || {};
  const nextSubject = (b.subject ?? existing.subject).trim();
  const nextKnowledge = Array.isArray(b.knowledge) ? JSON.stringify(b.knowledge) : existing.knowledge;

  const nextAnalysis = b.analysis !== undefined ? b.analysis : existing.analysis;
  let nextAnalysisDone = existing.analysis_done ? 1 : 0;
  let nextAnalyzedAt = existing.analyzed_at || '';
  if (b.analysis_done !== undefined) {
    nextAnalysisDone = b.analysis_done ? 1 : 0;
    nextAnalyzedAt = nextAnalysisDone ? (b.analyzed_at || existing.analyzed_at || new Date().toISOString()) : '';
  } else if (b.analysis !== undefined) {
    if (!String(nextAnalysis || '').trim()) {
      nextAnalysisDone = 0;
      nextAnalyzedAt = '';
    } else if (nextAnalysis !== existing.analysis) {
      nextAnalysisDone = 1;
      nextAnalyzedAt = new Date().toISOString();
    }
  }

  db.prepare(`
    UPDATE zt_questions SET
      subject = ?,
      image = ?,
      regions = ?,
      text = ?,
      answer = ?,
      answer_image = ?,
      answer_blocks = ?,
      difficulty = ?,
      question_type = ?,
      knowledge = ?,
      analysis = ?,
      analysis_done = ?,
      analyzed_at = ?,
      content_blocks = ?
    WHERE id = ?
  `).run(
    nextSubject,
    b.image !== undefined ? b.image : existing.image,
    Array.isArray(b.regions) ? JSON.stringify(b.regions) : existing.regions,
    b.text !== undefined ? b.text : existing.text,
    b.answer !== undefined ? b.answer : existing.answer,
    b.answer_image !== undefined ? b.answer_image : existing.answer_image,
    Array.isArray(b.answer_blocks) ? JSON.stringify(b.answer_blocks) : existing.answer_blocks,
    b.difficulty !== undefined ? Math.max(1, Math.min(5, Number(b.difficulty) || 3)) : existing.difficulty,
    b.question_type !== undefined ? String(b.question_type).trim() : existing.question_type,
    nextKnowledge,
    nextAnalysis,
    nextAnalysisDone,
    nextAnalyzedAt,
    Array.isArray(b.content_blocks) ? JSON.stringify(b.content_blocks) : existing.content_blocks,
    id
  );

  if (Array.isArray(b.knowledge)) {
    const insKp = db.prepare('INSERT OR IGNORE INTO zt_knowledge_points (name, subject) VALUES (?, ?)');
    b.knowledge.forEach(k => {
      if (String(k).trim()) insKp.run(String(k).trim(), nextSubject);
    });
  }

  const row = db.prepare(`
    SELECT q.*, p.title AS paper_title, p.year AS paper_year, p.grade AS paper_grade
    FROM zt_questions q LEFT JOIN zt_papers p ON q.paper_id = p.id
    WHERE q.id = ?
  `).get(id);
  safeExportBankSnapshot();
  res.json({ question: formatQuestionRow(row) });
});

router.delete('/questions/:id', (req, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM zt_questions WHERE id = ?').run(id);
  // 同步从持久化组卷篮移除已删除的题目
  const bRow = db.prepare('SELECT value FROM zt_settings WHERE key = ?').get('export_basket');
  if (bRow) {
    const basket = safeParse(bRow.value, { selectedIds: [], exportOpts: {} });
    if (Array.isArray(basket.selectedIds) && basket.selectedIds.includes(id)) {
      basket.selectedIds = basket.selectedIds.filter(x => x !== id);
      db.prepare("UPDATE zt_settings SET value = ? WHERE key = 'export_basket'").run(JSON.stringify(basket));
    }
  }
  // 同步从已保存题单中移除已删除的题目（不影响题单本身读取）
  const allSets = db.prepare('SELECT id, question_ids FROM zt_question_sets').all();
  const updSet = db.prepare('UPDATE zt_question_sets SET question_ids = ? WHERE id = ?');
  for (const s of allSets) {
    const qids = safeParse(s.question_ids, []);
    if (Array.isArray(qids) && qids.includes(id)) {
      updSet.run(JSON.stringify(qids.filter(x => x !== id)), s.id);
    }
  }
  safeExportBankSnapshot();
  res.json({ deleted: true });
});

// ==================== 2.5 组卷篮 SQLite 持久化 ====================
function sanitizeOrderedQuestionIds(rawIds) {
  const existingIds = new Set(db.prepare('SELECT id FROM zt_questions').all().map(r => r.id));
  const list = Array.isArray(rawIds) ? rawIds.map(Number) : [];
  const seen = new Set();
  const result = [];
  for (const id of list) {
    if (existingIds.has(id) && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function formatQuestionSetRow(row, existingIdsSet) {
  if (!row) return null;
  const rawIds = safeParse(row.question_ids, []);
  const questionIds = Array.isArray(rawIds)
    ? rawIds.map(Number).filter(id => !existingIdsSet || existingIdsSet.has(id))
    : [];
  const exportOpts = safeParse(row.export_opts, {});
  return {
    id: row.id,
    name: row.name || '未命名题单',
    questionIds,
    questionCount: questionIds.length,
    exportOpts: exportOpts && typeof exportOpts === 'object' ? exportOpts : {},
    sortOrder: Number(row.sort_order) || 0,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

router.get('/basket', (req, res) => {
  const row = db.prepare('SELECT value FROM zt_settings WHERE key = ?').get('export_basket');
  const saved = row ? safeParse(row.value, {}) : {};
  const existingIds = new Set(db.prepare('SELECT id FROM zt_questions').all().map(r => r.id));
  const selectedIds = Array.isArray(saved.selectedIds)
    ? saved.selectedIds.map(Number).filter(id => existingIds.has(id))
    : [];
  let activeSetId = saved.activeSetId ? Number(saved.activeSetId) : null;
  if (activeSetId) {
    const exists = db.prepare('SELECT id FROM zt_question_sets WHERE id = ?').get(activeSetId);
    if (!exists) activeSetId = null;
  }
  res.json({
    selectedIds,
    exportOpts: saved.exportOpts && typeof saved.exportOpts === 'object' ? saved.exportOpts : null,
    activeSetId
  });
});

router.put('/basket', (req, res) => {
  const b = req.body || {};
  const selectedIds = sanitizeOrderedQuestionIds(b.selectedIds);
  let activeSetId = b.activeSetId ? Number(b.activeSetId) : null;
  if (activeSetId) {
    const exists = db.prepare('SELECT id FROM zt_question_sets WHERE id = ?').get(activeSetId);
    if (!exists) activeSetId = null;
  }
  const payload = {
    selectedIds,
    exportOpts: b.exportOpts && typeof b.exportOpts === 'object' ? b.exportOpts : undefined,
    activeSetId
  };
  db.prepare(`
    INSERT INTO zt_settings (key, value) VALUES ('export_basket', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(payload));
  safeExportBankSnapshot();
  res.json(payload);
});

// ==================== 2.6 已保存题单 SQLite 持久化 ====================
router.get('/sets', (req, res) => {
  const existingIds = new Set(db.prepare('SELECT id FROM zt_questions').all().map(r => r.id));
  const rows = db.prepare('SELECT * FROM zt_question_sets ORDER BY sort_order ASC, updated_at DESC, id DESC').all();
  res.json({ sets: rows.map(r => formatQuestionSetRow(r, existingIds)) });
});

router.put('/sets/reorder', (req, res) => {
  const rawIds = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
  const existingRows = db.prepare('SELECT id FROM zt_question_sets ORDER BY sort_order ASC, updated_at DESC, id DESC').all();
  const validSet = new Set(existingRows.map(r => r.id));
  const ordered = [];
  const seen = new Set();
  for (const x of rawIds) {
    const id = Number(x);
    if (validSet.has(id) && !seen.has(id)) {
      ordered.push(id);
      seen.add(id);
    }
  }
  for (const r of existingRows) {
    if (!seen.has(r.id)) ordered.push(r.id);
  }
  const upd = db.prepare('UPDATE zt_question_sets SET sort_order = ? WHERE id = ?');
  db.transaction(() => {
    ordered.forEach((id, idx) => upd.run(idx + 1, id));
  })();
  safeExportBankSnapshot();
  const existingIds = new Set(db.prepare('SELECT id FROM zt_questions').all().map(r => r.id));
  const rows = db.prepare('SELECT * FROM zt_question_sets ORDER BY sort_order ASC, updated_at DESC, id DESC').all();
  res.json({ sets: rows.map(r => formatQuestionSetRow(r, existingIds)) });
});

router.post('/sets', (req, res) => {
  const b = req.body || {};
  const exportOpts = b.exportOpts && typeof b.exportOpts === 'object' ? b.exportOpts : {};
  const name = String(b.name || exportOpts.title || exportOpts.subtitle || '').trim() || '未命名题单';
  const questionIds = sanitizeOrderedQuestionIds(b.questionIds);
  const minRow = db.prepare('SELECT MIN(sort_order) AS min_ord FROM zt_question_sets').get();
  const nextOrder = minRow && minRow.min_ord !== null ? Number(minRow.min_ord) - 1 : 0;
  const info = db.prepare(`
    INSERT INTO zt_question_sets (name, question_ids, export_opts, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(name, JSON.stringify(questionIds), JSON.stringify(exportOpts), nextOrder);
  const row = db.prepare('SELECT * FROM zt_question_sets WHERE id = ?').get(info.lastInsertRowid);
  safeExportBankSnapshot();
  res.status(201).json({ set: formatQuestionSetRow(row) });
});

router.patch('/sets/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM zt_question_sets WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: '题单不存在' });

  const b = req.body || {};
  const nextName = b.name !== undefined ? String(b.name).trim() : existing.name;
  if (!nextName) return res.status(400).json({ error: '题单名称不能为空' });
  const nextIds = b.questionIds !== undefined
    ? JSON.stringify(sanitizeOrderedQuestionIds(b.questionIds))
    : existing.question_ids;
  const nextOpts = b.exportOpts !== undefined && typeof b.exportOpts === 'object'
    ? JSON.stringify(b.exportOpts)
    : existing.export_opts;

  db.prepare(`
    UPDATE zt_question_sets
    SET name = ?, question_ids = ?, export_opts = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(nextName, nextIds, nextOpts, id);

  const row = db.prepare('SELECT * FROM zt_question_sets WHERE id = ?').get(id);
  safeExportBankSnapshot();
  res.json({ set: formatQuestionSetRow(row) });
});

router.delete('/sets/:id', (req, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM zt_question_sets WHERE id = ?').run(id);
  // 若当前组卷篮正指向该题单，解除 activeSetId 关联，不清空当前组卷篮题目
  const bRow = db.prepare('SELECT value FROM zt_settings WHERE key = ?').get('export_basket');
  if (bRow) {
    const basket = safeParse(bRow.value, {});
    if (Number(basket.activeSetId) === id) {
      basket.activeSetId = null;
      db.prepare("UPDATE zt_settings SET value = ? WHERE key = 'export_basket'").run(JSON.stringify(basket));
    }
  }
  safeExportBankSnapshot();
  res.json({ deleted: true });
});

// ==================== 3. 知识点与设置 ====================
router.get('/knowledge', (req, res) => {
  const list = db.prepare('SELECT * FROM zt_knowledge_points ORDER BY subject, id ASC').all();
  res.json({ knowledge: list });
});

router.post('/knowledge', (req, res) => {
  const name = ((req.body && req.body.name) || '').trim();
  const subject = ((req.body && req.body.subject) || '信息技术').trim();
  if (!name) return res.status(400).json({ error: '知识点名称不能为空' });
  db.prepare('INSERT OR IGNORE INTO zt_knowledge_points (name, subject) VALUES (?, ?)').run(name, subject);
  const list = db.prepare('SELECT * FROM zt_knowledge_points ORDER BY subject, id ASC').all();
  safeExportBankSnapshot();
  res.status(201).json({ knowledge: list });
});

router.get('/settings', (req, res) => {
  const ai = getAiConfig();
  const storage = getBankSyncStatus();
  const stats = {
    papersCount: db.prepare('SELECT COUNT(*) AS c FROM zt_papers').get().c,
    questionsCount: db.prepare('SELECT COUNT(*) AS c FROM zt_questions').get().c,
    recognizedCount: db.prepare("SELECT COUNT(*) AS c FROM zt_questions WHERE TRIM(text) != ''").get().c,
    analyzedCount: db.prepare("SELECT COUNT(*) AS c FROM zt_questions WHERE analysis_done = 1 AND TRIM(COALESCE(analysis, '')) != ''").get().c,
    questionSetsCount: db.prepare('SELECT COUNT(*) AS c FROM zt_question_sets').get().c,
    knowledgeCount: db.prepare('SELECT COUNT(*) AS c FROM zt_knowledge_points').get().c,
    dbPath: DB_PATH,
    papersDir: storage.papersDir,
    storage
  };
  res.json({ ai, stats, storage });
});

router.put('/settings', (req, res) => {
  const incoming = (req.body && req.body.ai) || {};
  const merged = getAiConfig(incoming);
  db.prepare(`
    INSERT INTO zt_settings (key, value) VALUES ('ai', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(merged));
  res.json({ ai: merged });
});

router.get('/storage', (req, res) => {
  res.json({ storage: getBankSyncStatus(), dbPath: DB_PATH });
});

router.put('/storage', (req, res) => {
  try {
    const b = req.body || {};
    const prevStorage = getStoragePathsSnapshot();
    const rawSyncDir = typeof b.syncDir === 'string' ? b.syncDir : '';
    const mode = String(b.mode || (rawSyncDir.trim() ? 'export' : 'save_only')).toLowerCase();

    const saved = setConfiguredSyncDir(rawSyncDir);
    let migration = null;
    let exportRes = null;
    let importRes = null;

    if (saved.isCustom) {
      if (mode === 'import') {
        importRes = importBankSnapshot({ force: true });
        if (!importRes.imported) {
          // 若同步盘里尚无 snapshot.json，给出明确提示
          return res.status(400).json({
            error: `已保存路径，但在该目录未找到 snapshot.json（${getBankSyncStatus().snapshotPath}）。请先在有数据的电脑上点击「保存路径并同步当前题库到空间」。`,
            storage: getBankSyncStatus()
          });
        }
        invalidateLiteQuestionsCache();
      } else if (mode === 'export') {
        const targetPapersDir = getPapersDir();
        migration = migratePapersToDir([prevStorage.papersDir, DEFAULT_PAPERS_DIR], targetPapersDir);
        exportRes = exportBankSnapshot();
      }
    }

    res.json({
      saved,
      mode,
      migration,
      exportRes,
      importRes,
      storage: getBankSyncStatus()
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/clear', (req, res) => {
  const papers = db.prepare('SELECT file_path FROM zt_papers').all();
  const curPapersDir = getPapersDir();
  papers.forEach(p => {
    if (p.file_path) {
      const fp = path.join(curPapersDir, path.basename(p.file_path));
      if (fs.existsSync(fp)) {
        try { fs.unlinkSync(fp); } catch (_) {}
      }
    }
  });
  db.prepare('DELETE FROM zt_questions').run();
  db.prepare('DELETE FROM zt_papers').run();
  db.prepare('DELETE FROM zt_question_sets').run();
  db.prepare("DELETE FROM zt_settings WHERE key = 'export_basket'").run();
  if (req.body && req.body.restoreSamples) {
    seedZhiti();
  }
  safeExportBankSnapshot();
  res.json({ cleared: true });
});

// ==================== 3.5 脱敏题库云端同步接口（支持自定义百度网盘同步空间） ====================
router.get('/sync/status', (req, res) => {
  res.json(getBankSyncStatus());
});

router.post('/sync/export', (req, res) => {
  try {
    const curStorage = getStoragePathsSnapshot();
    let migration = null;
    if (curStorage.isCustomSyncDir) {
      migration = migratePapersToDir([DEFAULT_PAPERS_DIR], curStorage.papersDir);
    }
    const result = exportBankSnapshot();
    res.json({ ...result, migration, storage: getBankSyncStatus() });
  } catch (err) {
    res.status(500).json({ error: '导出题库快照失败：' + err.message });
  }
});

router.post('/sync/import', (req, res) => {
  try {
    const force = Boolean(req.body && req.body.force);
    const result = importBankSnapshot({ force });
    if (result.imported) invalidateLiteQuestionsCache();
    res.json({ ...result, storage: getBankSyncStatus() });
  } catch (err) {
    res.status(500).json({ error: '导入题库快照失败：' + err.message });
  }
});

// ==================== 4. AI 辅助代理接口（兼容 DeepSeek / 通义千问 / OpenAI） ====================
router.post('/ai/models', async (req, res) => {
  try {
    const config = getAiConfig(req.body && req.body.ai);
    if (!config.apiKey || !config.apiKey.trim()) {
      return res.status(400).json({ error: '请先填写 API 密钥后再拉取可用模型' });
    }
    const baseUrl = String(config.baseUrl || '').replace(/\/+$/, '');
    const resp = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${config.apiKey.trim()}` }
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      return res.status(400).json({ error: `拉取模型列表失败（${resp.status}）：${detail.slice(0, 150)}` });
    }
    const data = await resp.json();
    const list = Array.isArray(data?.data) ? data.data.map(m => m.id).filter(Boolean).sort() : [];
    res.json({ models: list });
  } catch (err) {
    res.status(400).json({ error: '拉取模型列表失败：' + err.message });
  }
});

router.post('/ai/test', async (req, res) => {
  try {
    const config = getAiConfig(req.body && req.body.ai);
    const reply = await callAiChat(config, [{ role: 'user', content: '请回复“连接成功”四个字。' }], { maxTokens: 64, timeoutMs: 25000 });
    res.json({ ok: true, reply });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/ai/recognize-question', async (req, res) => {
  try {
    const { questionId, image } = req.body || {};
    let imgData = image || '';
    if (!imgData && questionId) {
      const q = db.prepare('SELECT image FROM zt_questions WHERE id = ?').get(Number(questionId));
      imgData = q ? q.image : '';
    }
    if (!imgData) return res.status(400).json({ error: '该题目没有原图，无法进行视觉识别' });

    const config = getAiConfig();
    const systemPrompt = [
      '你是一名浙江高中技术（信息技术/通用技术）试卷专业转录员。唯一任务是把图片中的题目原样转录为规范的 Markdown 文档。',
      '禁止解答、改写、纠错、翻译或补充图片中没有的内容。',
      '直接输出 Markdown 正文，不要在最外层套 ```markdown 围栏，不要输出任何开场白或解释。'
    ].join('\n');
    const userPrompt = [
      '请将这张试卷裁剪图中的题目严格按原样转录为 Markdown，务必遵守以下规则：',
      '1. 【代码块与缩进】凡是程序代码段（如 Python / 伪代码），必须用 ```python 和 ``` 包裹，严格保留每一行的层级缩进（每级缩进 4 个空格，尤其是 while / for / if / elif / else / def 内部语句的缩进绝不可丢失！）。',
      '2. 【代码方框与下划线填空】若程序代码段中包含待填空的矩形方框（空白长方框或带标号如①的方框），绝不可留空行或忽略，必须在原缩进位置单独输出一行 `[方框]`（若框内有标号如①则写 `[方框：①]`）；若代码或题干中包含带下划线的编号填空（例如下划线上的 (1)、(2)、(3) 或 ①、②），务必保留下划线写成 `___(1)___`、`___(2)___`、`___①___` 格式，不可省略下划线！',
      '3. 【符号准确】严格区分 Python 列表与切片使用的方括号 [...]（例如 s[:k]、[2,9,6,8,5,7,4]）与集合花括号 {...}，切勿把 [ ] 误识别为 { }，也不要遗漏冒号 :。',
      '4. 【公式规范】数学公式使用 LaTeX（行内 $...$，独立 $$...$$），但 Python 代码块及选项中的程序代码语句均禁止使用 $ 符号包裹，直接原样输出代码文本。',
      '5. 【选项紧凑排版】选择题选项 A. B. C. D. 按顺序逐项输出（每项从 A./B./C./D. 开头，多行代码选项务必保留每行缩进），不要把 A/B/C/D 选项放进 Markdown 表格（| A. | B. |）或用 <br> 拼接，系统会自动将选项排成每行两列；单行选项之间只用单个换行符紧挨排列，禁止插入空行。',
      '6. 【配图与坐标】若题中包含电路图、流程图、三视图、机械结构图、表格等非文字图形，务必在图形对应位置单独输出一行：`![图示](bbox:x,y,w,h)`，其中 x,y 为图形左上角、w,h 为宽高的归一化坐标（范围 0.00~1.00，相对整张输入图片，可略留 0.02 边距防止裁掉元件符号和标号，例如 `![图示](bbox:0.55,0.12,0.42,0.72)`），不要只写文字描述。',
      '7. 看不清的字写成 □，不要随意猜测。'
    ].join('\n');

    const raw = await callAiChat(config, [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: [{ type: 'text', text: userPrompt }, { type: 'image_url', image_url: { url: imgData } }] }
    ], { model: (config.visionModel || '').trim() || config.model, temperature: 0, maxTokens: 4096, timeoutMs: 90000, disableThinking: true });

    const plainText = compactRecognizedMarkdown(stripOuterMarkdownFence(raw));
    const blocks = [];

    let updated = null;
    if (questionId) {
      const existingQ = db.prepare('SELECT question_type FROM zt_questions WHERE id = ?').get(Number(questionId));
      const inferredType = inferQuestionTypeFromText(plainText, existingQ ? existingQ.question_type : '单选题');
      db.prepare('UPDATE zt_questions SET text = ?, content_blocks = ?, question_type = ? WHERE id = ?')
        .run(plainText, JSON.stringify(blocks), inferredType, Number(questionId));
      const row = db.prepare('SELECT q.*, p.title AS paper_title, p.year AS paper_year, p.grade AS paper_grade FROM zt_questions q LEFT JOIN zt_papers p ON q.paper_id = p.id WHERE q.id = ?').get(Number(questionId));
      updated = formatQuestionRow(row);
      safeExportBankSnapshot();
    }

    res.json({ text: plainText, blocks, question: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/ai/recognize-answer', async (req, res) => {
  try {
    const { questionId, answerImage } = req.body || {};
    let imgData = answerImage || '';
    if (imgData && questionId) {
      db.prepare('UPDATE zt_questions SET answer_image = ? WHERE id = ?').run(imgData, Number(questionId));
    }
    if (!imgData && questionId) {
      const q = db.prepare('SELECT answer_image FROM zt_questions WHERE id = ?').get(Number(questionId));
      imgData = q ? q.answer_image : '';
    }
    if (!imgData) return res.status(400).json({ error: '请先上传、粘贴或框选参考答案图片' });

    const config = getAiConfig();
    const systemPrompt = [
      '你是一名浙江高中技术（信息技术/通用技术）试卷参考答案与解析转录专家。',
      '请把图片中的内容准确提取并拆分为「参考答案(answer)」和「答案解析(analysis)」两部分，严格输出合法 JSON：',
      '{"answer":"...","analysis":"..."}',
      '规则：',
      '1. 只输出 JSON 对象本身，不要在最外层包裹 markdown 代码围栏或输出其他说明文字。',
      '2. 若图片中同时有答案和解析/详解/评分说明，分别填入 answer 和 analysis；若图片中只有答案没有解析，则 analysis 填 ""。',
      '3. 保留规范的 Markdown 与 LaTeX：数学公式行内用 $...$、独立用 $$...$$；涉及 Python 等程序代码请用 ```python\\n...\\n``` 包裹并严格保留 4 空格缩进（注意在 JSON 字符串中正确转义换行 \\n 和反斜杠 \\\\）。',
      '4. 严格原样提取，切勿篡改选项字母、数值或公式。'
    ].join('\n');

    const raw = await callAiChat(config, [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: [{ type: 'text', text: '请从这张答案截图中提取参考答案（answer）和解析（analysis），按 JSON 返回：' }, { type: 'image_url', image_url: { url: imgData } }] }
    ], { model: (config.visionModel || '').trim() || config.model, temperature: 0, maxTokens: 4096, timeoutMs: 90000, disableThinking: true });

    const cleaned = stripOuterMarkdownFence(raw);
    let answerText = '';
    let analysisText = '';
    let parsedOk = false;

    try {
      const m = cleaned.match(/\{[\s\S]*\}/);
      if (m) {
        const obj = JSON.parse(m[0]);
        if (typeof obj.answer === 'string' || typeof obj.analysis === 'string') {
          answerText = String(obj.answer || '').trim();
          analysisText = String(obj.analysis || '').trim();
          parsedOk = true;
        }
      }
    } catch (_) {}

    if (!parsedOk) {
      // 兜底：若模型未按 JSON 输出，尝试按“解析：”拆分或全部作为参考答案
      const splitMatch = cleaned.match(/([\s\S]*?)(?:^|\n)\s*(?:\*\*|【)?(?:解析|详解|答案解析|思路分析)(?:\*\*|】)?[：:]\s*([\s\S]*)/);
      if (splitMatch) {
        answerText = splitMatch[1].replace(/^(?:\*\*|【)?(?:参考答案|答案)(?:\*\*|】)?[：:]\s*/, '').trim();
        analysisText = splitMatch[2].trim();
      } else {
        answerText = cleaned;
      }
    }

    let updated = null;
    if (questionId) {
      if (analysisText) {
        db.prepare('UPDATE zt_questions SET answer = ?, analysis = ? WHERE id = ?')
          .run(answerText, analysisText, Number(questionId));
      } else {
        db.prepare('UPDATE zt_questions SET answer = ? WHERE id = ?')
          .run(answerText, Number(questionId));
      }
      const row = db.prepare('SELECT q.*, p.title AS paper_title, p.year AS paper_year, p.grade AS paper_grade FROM zt_questions q LEFT JOIN zt_papers p ON q.paper_id = p.id WHERE q.id = ?').get(Number(questionId));
      updated = formatQuestionRow(row);
      safeExportBankSnapshot();
    }
    res.json({ answer: answerText, analysis: analysisText, question: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/ai/recommend-knowledge', async (req, res) => {
  try {
    const { questionId, text, subject } = req.body || {};
    let qText = text || '';
    let qSubj = subject || '信息技术';
    if (!qText && questionId) {
      const q = db.prepare('SELECT text, subject FROM zt_questions WHERE id = ?').get(Number(questionId));
      if (q) { qText = q.text; qSubj = q.subject; }
    }
    if (!qText.trim()) return res.status(400).json({ error: '请先识别或填写题干文字后再推荐知识点' });

    const existing = db.prepare('SELECT name FROM zt_knowledge_points ORDER BY subject, id').all().map(r => r.name);
    const config = getAiConfig();
    const raw = await callAiChat(config, [
      {
        role: 'system',
        content: '你是一位浙江高中技术及中小学教研专家。请依据题目内容推荐 2-4 个最贴切的知识点。优先使用候选知识点列表中的名称；若确实没有合适的，可补充简洁的新知识点（不超过 10 个字）。只返回 JSON 数组，例如 ["对分查找","三极管开关电路"]，不要任何解释。'
      },
      {
        role: 'user',
        content: `学科：${qSubj}\n题目内容：\n${qText.slice(0, 3500)}\n候选知识点：${existing.slice(0, 80).join('、')}`
      }
    ], { maxTokens: 4096 });

    const cleaned = stripFence(raw);
    let tags = [];
    const match = cleaned.match(/\[[\s\S]*\]/);
    if (match) {
      try {
        const parsed = JSON.parse(match[0]);
        if (Array.isArray(parsed)) tags = parsed.map(x => String(x).trim()).filter(Boolean).slice(0, 5);
      } catch (_) {}
    }
    if (!tags.length) {
      tags = cleaned.split(/[，,、；;\n]/).map(s => s.replace(/["'[\]{}]/g, '').trim()).filter(Boolean).slice(0, 4);
    }

    let updated = null;
    if (questionId && tags.length) {
      const insKp = db.prepare('INSERT OR IGNORE INTO zt_knowledge_points (name, subject) VALUES (?, ?)');
      tags.forEach(t => insKp.run(t, qSubj));
      db.prepare('UPDATE zt_questions SET knowledge = ? WHERE id = ?').run(JSON.stringify(tags), Number(questionId));
      const row = db.prepare('SELECT q.*, p.title AS paper_title, p.year AS paper_year, p.grade AS paper_grade FROM zt_questions q LEFT JOIN zt_papers p ON q.paper_id = p.id WHERE q.id = ?').get(Number(questionId));
      updated = formatQuestionRow(row);
      safeExportBankSnapshot();
    }
    res.json({ knowledge: tags, question: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/ai/analyze-question', async (req, res) => {
  try {
    const { questionId, text, answer, subject } = req.body || {};
    let qText = text || '', qAns = answer || '', qSubj = subject || '信息技术';
    if (!qText && questionId) {
      const q = db.prepare('SELECT text, answer, subject FROM zt_questions WHERE id = ?').get(Number(questionId));
      if (q) { qText = q.text; qAns = q.answer; qSubj = q.subject; }
    }
    if (!qText.trim()) return res.status(400).json({ error: '请先识别或填写题干文字后再生成题目理解' });

    const config = getAiConfig();
    const raw = await callAiChat(config, [
      {
        role: 'system',
        content: [
          '你是一位高中教研专家。请用简洁中文分析这道题，分三点作答：',
          '（1）考查的核心知识点；',
          '（2）涉及的情境/物理或算法模型；',
          '（3）解题的关键思路与易错提示。',
          '数学公式用 LaTeX：行内用 $...$ 包裹。总字数控制在 250 字以内，不要复述原题。'
        ].join('\n')
      },
      {
        role: 'user',
        content: `学科：${qSubj}\n题目内容：\n${qText.slice(0, 3500)}${qAns ? `\n参考答案：${qAns}` : ''}`
      }
    ], { maxTokens: 4096 });

    const analysis = stripOuterMarkdownFence(raw);
    let updated = null;
    if (questionId) {
      db.prepare('UPDATE zt_questions SET analysis = ?, analysis_done = 1, analyzed_at = ? WHERE id = ?')
        .run(analysis, new Date().toISOString(), Number(questionId));
      const row = db.prepare('SELECT q.*, p.title AS paper_title, p.year AS paper_year, p.grade AS paper_grade FROM zt_questions q LEFT JOIN zt_papers p ON q.paper_id = p.id WHERE q.id = ?').get(Number(questionId));
      updated = formatQuestionRow(row);
      safeExportBankSnapshot();
    }
    res.json({ analysis, question: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/ai/generate-answer', async (req, res) => {
  try {
    const { questionId, text, subject } = req.body || {};
    let qText = text || '', qSubj = subject || '信息技术', qImg = '';
    if (questionId) {
      const q = db.prepare('SELECT text, subject, image FROM zt_questions WHERE id = ?').get(Number(questionId));
      if (q) {
        if (!qText) qText = q.text;
        qSubj = q.subject || qSubj;
        qImg = q.image || '';
      }
    }
    if (!qText.trim() && !qImg) return res.status(400).json({ error: '请先识别或输入题干文字' });

    const config = getAiConfig();
    const useVision = Boolean(qImg && (config.visionModel || '').trim());
    const userContent = useVision
      ? [
          { type: 'text', text: `学科：${qSubj}\n请结合题目图片（含电路图/结构图）与题干给出准确的中文参考答案与简洁解析：\n${qText.slice(0, 3500)}` },
          { type: 'image_url', image_url: { url: qImg } }
        ]
      : `学科：${qSubj}\n题目：\n${qText.slice(0, 3500)}`;

    const raw = await callAiChat(config, [
      {
        role: 'system',
        content: '你是一位浙江高中技术学科金牌教师。请直接用简洁规范的中文 Markdown 给出该题准确的参考答案与简要解析（不要输出思考过程）：涉及代码请使用 ```python 代码块并保留正确缩进，数学公式使用 LaTeX（$...$）。'
      },
      { role: 'user', content: userContent }
    ], {
      model: useVision ? config.visionModel.trim() : config.model,
      maxTokens: 8192
    });

    const answer = stripOuterMarkdownFence(raw);
    let updated = null;
    if (questionId) {
      db.prepare('UPDATE zt_questions SET answer = ? WHERE id = ?').run(answer, Number(questionId));
      const row = db.prepare('SELECT q.*, p.title AS paper_title, p.year AS paper_year, p.grade AS paper_grade FROM zt_questions q LEFT JOIN zt_papers p ON q.paper_id = p.id WHERE q.id = ?').get(Number(questionId));
      updated = formatQuestionRow(row);
      safeExportBankSnapshot();
    }
    res.json({ answer, question: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==================== 5. 原生 Word (.docx) 试卷导出 ====================
function parseDataUrlImage(dataUrl) {
  const m = String(dataUrl || '').match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/i);
  if (!m) return null;
  const type = m[1].toLowerCase() === 'png' ? 'png' : 'jpg';
  const buffer = Buffer.from(m[2], 'base64');
  let natW = 0, natH = 0;
  if (type === 'png' && buffer.length >= 24) {
    natW = buffer.readUInt32BE(16);
    natH = buffer.readUInt32BE(20);
  } else if (type === 'jpg') {
    let i = 2;
    while (i + 9 < buffer.length) {
      if (buffer[i] !== 0xff) { i++; continue; }
      const marker = buffer[i + 1];
      if (marker >= 0xc0 && marker <= 0xc3) {
        natH = buffer.readUInt16BE(i + 5);
        natW = buffer.readUInt16BE(i + 7);
        break;
      }
      const segLen = buffer.readUInt16BE(i + 2);
      i += 2 + segLen;
    }
  }
  return { type, buffer, natW, natH };
}

function fitWordImgSize(img, maxW = 540, maxH = 380) {
  if (!img || !img.natW || !img.natH) return { width: 480, height: 240 };
  const ratio = Math.min(maxW / img.natW, maxH / img.natH, 1);
  return {
    width: Math.max(80, Math.round(img.natW * ratio)),
    height: Math.max(40, Math.round(img.natH * ratio))
  };
}

function getDateStamp6() {
  const d = new Date();
  return `${String(d.getFullYear()).slice(-2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

function withDateSuffix(text, sep = ' ') {
  const stamp = getDateStamp6();
  const base = String(text || '').trim();
  if (!base) return stamp;
  if (base.endsWith(stamp)) return base;
  return `${base}${sep}${stamp}`;
}

const DOCX_LATEX_SYMBOLS = {
  varphi: 'φ', phi: 'φ', Phi: 'Φ', Omega: 'Ω', omega: 'ω',
  mu: 'μ', tau: 'τ', alpha: 'α', beta: 'β', gamma: 'γ', Gamma: 'Γ',
  delta: 'δ', Delta: 'Δ', theta: 'θ', Theta: 'Θ', lambda: 'λ',
  pi: 'π', eta: 'η', rho: 'ρ', sigma: 'σ', Sigma: 'Σ', epsilon: 'ε', varepsilon: 'ε',
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓',
  leq: '≤', le: '≤', leqslant: '≤', geq: '≥', ge: '≥', geqslant: '≥', neq: '≠', ne: '≠',
  gg: '≫', ll: '≪',
  approx: '≈', equiv: '≡', sim: '~', propto: '∝', infty: '∞',
  leftarrow: '←', gets: '←', rightarrow: '→', to: '→', leftrightarrow: '↔',
  Leftarrow: '⇐', Rightarrow: '⇒', Leftrightarrow: '⇔',
  uparrow: '↑', downarrow: '↓',
  cdots: '…', dots: '…', ldots: '…',
  lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉',
  in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', cup: '∪', cap: '∩',
  oplus: '⊕', otimes: '⊗', odot: '⊙', land: '∧', lor: '∨', lnot: '¬', neg: '¬',
  blacktriangle: '▲', triangle: '△', bigtriangleup: '△', blacktriangledown: '▼', triangledown: '▽',
  blacksquare: '■', square: '□', bullet: '•', star: '★', bigstar: '★', diamond: '◇', blacklozenge: '◆',
  enspace: '\u2002', thinspace: ' ', space: ' ',
  circ: '°', degree: '°', angle: '∠', perp: '⊥', parallel: '∥',
  bmod: ' mod ', mod: ' mod ',
  log: 'log', ln: 'ln', sin: 'sin', cos: 'cos', tan: 'tan', max: 'max', min: 'min',
  left: '', right: '', big: '', Big: '', bigg: '', Bigg: '',
  displaystyle: '', textstyle: '', limits: ''
};
const DOCX_UPRIGHT_WRAPPERS = new Set(['text', 'mathrm', 'textrm', 'operatorname', 'mathbf', 'textbf', 'mathsf']);
const DOCX_ITALIC_WRAPPERS = new Set(['mathit', 'textit']);
const DOCX_OVERLINE_WRAPPERS = new Set(['overline', 'bar']);
const DOCX_UNDERLINE_WRAPPERS = new Set(['underline']);
const DOCX_FRAC_CMDS = new Set(['frac', 'dfrac', 'tfrac']);
const DOCX_BARE_SUB_RE = /(?<![A-Za-z0-9_])([uUIRVCL])_(?:\{([^}]+)\}|([io0-9]|p[1-9]|P[1-9]|t[1-9]?|T[1-9]?|B|C|E|BE|CE|CES|CC|ref|REF|OM|VD|max|min))(?![A-Za-z0-9_])/g;

function pushDocxSeg(out, text, style) {
  if (!text) return;
  const seg = {
    text,
    sub: Boolean(style.sub),
    sup: Boolean(style.sup),
    italic: Boolean(style.italic),
    underline: Boolean(style.underline)
  };
  const prev = out[out.length - 1];
  if (prev && prev.sub === seg.sub && prev.sup === seg.sup && prev.italic === seg.italic && prev.underline === seg.underline) {
    prev.text += seg.text;
  } else {
    out.push(seg);
  }
}

function readDocxBraced(str, startPos) {
  let i = startPos;
  while (i < str.length && str[i] === ' ') i++;
  if (i >= str.length || str[i] !== '{') return null;
  let depth = 1;
  let j = i + 1;
  while (j < str.length && depth > 0) {
    if (str[j] === '\\' && j + 1 < str.length) { j += 2; continue; }
    if (str[j] === '{') depth++;
    else if (str[j] === '}') depth--;
    j++;
  }
  return depth === 0
    ? { content: str.slice(i + 1, j - 1), nextPos: j }
    : { content: str.slice(i + 1), nextPos: str.length };
}

function readDocxLatexAtom(str, startPos) {
  let i = startPos;
  while (i < str.length && str[i] === ' ') i++;
  if (i >= str.length) return { content: '', nextPos: i };
  if (str[i] === '{') return readDocxBraced(str, i);
  if (str[i] === '\\') {
    const m = str.slice(i + 1).match(/^([a-zA-Z]+)/);
    if (m) {
      const cmd = m[1];
      const next = i + 1 + cmd.length;
      if (DOCX_UPRIGHT_WRAPPERS.has(cmd) || DOCX_ITALIC_WRAPPERS.has(cmd) || DOCX_OVERLINE_WRAPPERS.has(cmd) || DOCX_UNDERLINE_WRAPPERS.has(cmd)) {
        const grp = readDocxBraced(str, next);
        if (grp) return { content: str.slice(i, grp.nextPos), nextPos: grp.nextPos };
      }
      return { content: '\\' + cmd, nextPos: next };
    }
    if (i + 1 < str.length) return { content: str.slice(i, i + 2), nextPos: i + 2 };
  }
  return { content: str[i], nextPos: i + 1 };
}

function parseDocxLatex(expr, style = {}, out = []) {
  const s = String(expr || '').trim();
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      if (i + 1 >= s.length) break;
      const nxt = s[i + 1];
      if (nxt === ',' || nxt === ';' || nxt === ':' || nxt === ' ') { pushDocxSeg(out, ' ', { ...style, italic: false }); i += 2; continue; }
      if (nxt === '!') { i += 2; continue; }
      if (nxt === '{' || nxt === '}' || nxt === '%' || nxt === '_' || nxt === '&' || nxt === '#' || nxt === '$') {
        pushDocxSeg(out, nxt, { ...style, italic: false });
        i += 2;
        continue;
      }
      const m = s.slice(i + 1).match(/^([a-zA-Z]+)/);
      if (m) {
        const cmd = m[1];
        i += 1 + cmd.length;
        if (cmd === 'quad') { pushDocxSeg(out, '\u3000', { ...style, italic: false }); continue; }
        if (cmd === 'qquad') { pushDocxSeg(out, '\u3000\u3000', { ...style, italic: false }); continue; }
        if (cmd === 'binom' || cmd === 'dbinom' || cmd === 'tbinom') {
          const top = readDocxLatexAtom(s, i);
          const bot = readDocxLatexAtom(s, top.nextPos);
          i = bot.nextPos;
          pushDocxSeg(out, 'C', { ...style, italic: false });
          parseDocxLatex(top.content, { ...style, sub: true, sup: false }, out);
          parseDocxLatex(bot.content, { ...style, sup: true, sub: false }, out);
          continue;
        }
        if (DOCX_UPRIGHT_WRAPPERS.has(cmd)) {
          const grp = readDocxLatexAtom(s, i); i = grp.nextPos;
          parseDocxLatex(grp.content, { ...style, upright: true, italic: false }, out);
          continue;
        }
        if (DOCX_ITALIC_WRAPPERS.has(cmd)) {
          const grp = readDocxLatexAtom(s, i); i = grp.nextPos;
          parseDocxLatex(grp.content, { ...style, upright: false, forceItalic: true }, out);
          continue;
        }
        if (DOCX_UNDERLINE_WRAPPERS.has(cmd)) {
          const grp = readDocxLatexAtom(s, i); i = grp.nextPos;
          parseDocxLatex(grp.content, { ...style, underline: true }, out);
          continue;
        }
        if (DOCX_OVERLINE_WRAPPERS.has(cmd)) {
          const grp = readDocxLatexAtom(s, i); i = grp.nextPos;
          parseDocxLatex(grp.content, style, out);
          continue;
        }
        if (DOCX_FRAC_CMDS.has(cmd)) {
          const num = readDocxLatexAtom(s, i);
          const den = readDocxLatexAtom(s, num.nextPos);
          i = den.nextPos;
          const numSegs = parseDocxLatex(num.content, style, []);
          const denSegs = parseDocxLatex(den.content, style, []);
          const wrapNum = /[+\-\s]/.test(numSegs.map(x => x.text).join(''));
          const wrapDen = /[+\-\s*/·×]/.test(denSegs.map(x => x.text).join(''));
          if (wrapNum) pushDocxSeg(out, '(', { ...style, italic: false });
          numSegs.forEach(sg => pushDocxSeg(out, sg.text, sg));
          if (wrapNum) pushDocxSeg(out, ')', { ...style, italic: false });
          pushDocxSeg(out, '/', { ...style, italic: false });
          if (wrapDen) pushDocxSeg(out, '(', { ...style, italic: false });
          denSegs.forEach(sg => pushDocxSeg(out, sg.text, sg));
          if (wrapDen) pushDocxSeg(out, ')', { ...style, italic: false });
          continue;
        }
        if (Object.prototype.hasOwnProperty.call(DOCX_LATEX_SYMBOLS, cmd)) {
          const sym = DOCX_LATEX_SYMBOLS[cmd];
          if (sym) pushDocxSeg(out, sym, { ...style, italic: false });
          if ((!sym || !/[a-zA-Z]$/.test(sym)) && s[i] === ' ' && s[i + 1] !== '\\') {
            i++;
          }
          continue;
        }
        pushDocxSeg(out, cmd, { ...style, italic: false });
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === '_') {
      const grp = readDocxLatexAtom(s, i + 1); i = grp.nextPos;
      parseDocxLatex(grp.content, { ...style, sub: true, sup: false }, out);
      continue;
    }
    if (ch === '^') {
      const grp = readDocxLatexAtom(s, i + 1); i = grp.nextPos;
      parseDocxLatex(grp.content, { ...style, sup: true, sub: false }, out);
      continue;
    }
    if (ch === '{') {
      const grp = readDocxBraced(s, i);
      if (grp) { i = grp.nextPos; parseDocxLatex(grp.content, style, out); continue; }
    }
    if (/[A-Za-z]/.test(ch)) {
      let j = i + 1;
      while (j < s.length && /[A-Za-z]/.test(s[j])) j++;
      const word = s.slice(i, j);
      const useItalic = Boolean(!style.upright && (style.forceItalic || word.length === 1));
      pushDocxSeg(out, word, { ...style, italic: useItalic });
      i = j;
      continue;
    }
    pushDocxSeg(out, ch, { ...style, italic: false });
    i++;
  }
  return out;
}

function parseDocxPlainChunk(chunk, style, out) {
  if (!chunk) return;
  DOCX_BARE_SUB_RE.lastIndex = 0;
  let last = 0;
  let m;
  while ((m = DOCX_BARE_SUB_RE.exec(chunk)) !== null) {
    if (m.index > last) pushDocxSeg(out, chunk.slice(last, m.index), style);
    pushDocxSeg(out, m[1], { ...style, italic: true });
    const subTxt = m[2] !== undefined ? m[2] : m[3];
    pushDocxSeg(out, subTxt, { ...style, sub: true, sup: false, italic: /^[a-zA-Z]$/.test(subTxt) });
    last = m.index + m[0].length;
  }
  if (last < chunk.length) pushDocxSeg(out, chunk.slice(last), style);
}

function parseDocxRichSegments(str, baseStyle = {}) {
  const normalized = String(str || '')
    .replace(/&emsp;?(?![a-zA-Z])/gi, '\u3000')
    .replace(/&ensp;?(?![a-zA-Z])/gi, ' ')
    .replace(/&nbsp;?(?![a-zA-Z])/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:div|p|center|b|i|strong|em)(?:\s+[^>]*)?>/gi, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/^###\s+/gm, '')
    .replace(/^>\s+/gm, '');

  const out = [];
  const tokenRe = /`([^`\n]+)`|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|<u>([\s\S]*?)<\/u>|<sub>([\s\S]*?)<\/sub>|<sup>([\s\S]*?)<\/sup>/gi;
  let last = 0;
  let m;
  while ((m = tokenRe.exec(normalized)) !== null) {
    if (m.index > last) parseDocxPlainChunk(normalized.slice(last, m.index), baseStyle, out);
    if (m[1] !== undefined) pushDocxSeg(out, m[1], { ...baseStyle, italic: false });
    else if (m[2] !== undefined) parseDocxLatex(m[2], baseStyle, out);
    else if (m[3] !== undefined) parseDocxLatex(m[3], baseStyle, out);
    else if (m[4] !== undefined) parseDocxRichSegments(m[4], { ...baseStyle, underline: true }).forEach(sg => pushDocxSeg(out, sg.text, sg));
    else if (m[5] !== undefined) parseDocxRichSegments(m[5], { ...baseStyle, sub: true, sup: false }).forEach(sg => pushDocxSeg(out, sg.text, sg));
    else if (m[6] !== undefined) parseDocxRichSegments(m[6], { ...baseStyle, sup: true, sub: false }).forEach(sg => pushDocxSeg(out, sg.text, sg));
    last = m.index + m[0].length;
  }
  if (last < normalized.length) parseDocxPlainChunk(normalized.slice(last), baseStyle, out);
  return out;
}

function buildDocxRichRuns(str, runOpts = {}, keepLeadingSpaces = false) {
  let segs = parseDocxRichSegments(str);
  if (keepLeadingSpaces && segs.length && segs[0].text) {
    segs = [{ ...segs[0], text: segs[0].text.replace(/^ +/, m => '\u00A0'.repeat(m.length)) }, ...segs.slice(1)];
  }
  if (!segs.length) return [new TextRun({ text: ' ', ...runOpts })];
  return segs.map(seg => {
    const opts = { ...runOpts, text: seg.text };
    if (seg.sub) opts.subScript = true;
    if (seg.sup) opts.superScript = true;
    if (seg.italic) opts.italics = true;
    if (seg.underline) opts.underline = { type: UnderlineType.SINGLE, color: runOpts.color || '000000' };
    return new TextRun(opts);
  });
}

router.post('/export/docx', async (req, res) => {
  try {
    const { questionIds, options, inlineFigures } = req.body || {};
    if (!Array.isArray(questionIds) || questionIds.length === 0) {
      return res.status(400).json({ error: '请至少选择一道题目导出' });
    }
    const opts = {
      title: '浙江高中技术选考精选试卷',
      subtitle: '郑老师的技术课 × 智能题库',
      showAnswer: true,
      showNumber: true,
      onePerPage: false,
      pageSize: 'a4',
      margin: 18,
      fileName: '浙江高中技术试卷',
      ...(options || {})
    };
    const finalTitle = opts.title && opts.title.trim() ? withDateSuffix(opts.title, ' ') : '';
    const finalFile = withDateSuffix(opts.fileName || opts.title || '试卷', '_');

    const getQ = db.prepare('SELECT * FROM zt_questions WHERE id = ?');
    const questions = questionIds.map(id => formatQuestionRow(getQ.get(Number(id)))).filter(Boolean);
    if (!questions.length) return res.status(404).json({ error: '未找到所选题目' });

    const children = [];
    if (finalTitle) {
      children.push(new Paragraph({
        heading: HeadingLevel.HEADING_1,
        alignment: AlignmentType.CENTER,
        spacing: { after: 120 },
        children: [new TextRun({ text: finalTitle, bold: true, size: 36, font: 'Microsoft YaHei' })]
      }));
    }
    if (opts.subtitle && opts.subtitle.trim()) {
      children.push(new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 240 },
        border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'CBD5E1' } },
        children: [new TextRun({ text: opts.subtitle.trim(), size: 20, color: '64748B', font: 'Microsoft YaHei' })]
      }));
    }

    questions.forEach((q, idx) => {
      if (opts.onePerPage && idx > 0) {
        children.push(new Paragraph({ children: [new PageBreak()] }));
      }
      const prefix = opts.showNumber ? `${idx + 1}. ` : '';
      const metaTag = `[${q.subject} · ${q.question_type}]  #${q.id}`;
      // 先收集本题所有段落配置，除末段外全部设置 keepNext: true，让 Word/WPS 自动实现整题不跨页
      const qParaConfigs = [];

      qParaConfigs.push({
        spacing: { before: 200, after: 80 },
        children: [
          new TextRun({ text: prefix, bold: true, size: 22, font: 'Microsoft YaHei' }),
          new TextRun({ text: metaTag, size: 18, color: '475569', font: 'Microsoft YaHei' })
        ]
      });

      const qFigs = (inlineFigures && Array.isArray(inlineFigures[q.id])) ? inlineFigures[q.id] : [];
      let figCursor = 0;
      let embeddedInlineFig = false;

      if (q.text && q.text.trim()) {
        let inCode = false;
        const lines = q.text.split(/\r?\n/);
        const matchOptStart = (ln, letter) => new RegExp(`^[ \\t]*(?:[（(]?${letter}[)）]|${letter}[.、．])`).test(ln || '');
        const isStopLn = (ln) => {
          const t = String(ln || '').trim();
          return Boolean(t && (/^```/.test(t) || /^!\[[^\]]*\]\(bbox:[^)]+\)$/.test(t) || /^(?:>\s*)?\[图示\]$/.test(t) || /^### /.test(t)));
        };
        const extractOptBlock = (startIdx) => {
          if (!matchOptStart(lines[startIdx], 'A')) return null;
          const seq = ['A', 'B', 'C', 'D'];
          const items = [{ letter: 'A', lines: [lines[startIdx]] }];
          let expectedIdx = 1;
          let j = startIdx + 1;
          while (j < lines.length) {
            const ln = lines[j];
            if (isStopLn(ln)) break;
            if (expectedIdx < seq.length && matchOptStart(ln, seq[expectedIdx])) {
              items.push({ letter: seq[expectedIdx], lines: [ln] });
              expectedIdx++;
              j++;
              continue;
            }
            if (!ln.trim()) {
              let k = j + 1;
              while (k < lines.length && !lines[k].trim()) k++;
              if (k < lines.length && expectedIdx < seq.length && matchOptStart(lines[k], seq[expectedIdx])) {
                j = k;
                continue;
              }
              break;
            }
            const curItem = items[items.length - 1];
            if (curItem.lines.length >= 10) break;
            if (expectedIdx >= seq.length) {
              const prevMulti = items.length >= 2 && items.slice(0, -1).some(it => it.lines.length > 1);
              if (!prevMulti && !/^[ \t]{2,}/.test(ln)) break;
            }
            curItem.lines.push(ln);
            j++;
          }
          return items.length >= 2 ? { items, endIdx: j } : null;
        };
        const noBorder = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
        const cellBorders = { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder };
        const solidBorder = { style: BorderStyle.SINGLE, size: 6, color: '000000' };
        const gridCellBorders = { top: solidBorder, bottom: solidBorder, left: solidBorder, right: solidBorder };
        const isMdSep = (ln) => /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(String(ln || ''));
        const splitMdRow = (ln) => {
          let s = String(ln || '').trim();
          if (s.startsWith('|')) s = s.slice(1);
          if (s.endsWith('|')) s = s.slice(0, -1);
          return s.split('|').map(c => c.trim());
        };
        const extractMdTbl = (startIdx) => {
          if (startIdx + 1 >= lines.length) return null;
          if (!String(lines[startIdx] || '').includes('|') || !isMdSep(lines[startIdx + 1])) return null;
          const head = splitMdRow(lines[startIdx]);
          if (head.length < 2) return null;
          const rows = [head];
          let j = startIdx + 2;
          while (j < lines.length) {
            const ln = String(lines[j] || '');
            if (!ln.trim() || !ln.includes('|') || isStopLn(ln)) break;
            const cells = splitMdRow(ln);
            if (cells.length < 2) break;
            rows.push(cells);
            j++;
          }
          const colCount = Math.max(...rows.map(r => r.length));
          const normRows = rows.map(r => {
            const out = r.slice(0, colCount);
            while (out.length < colCount) out.push('');
            return out;
          });
          return { rows: normRows, colCount, endIdx: j };
        };

        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          const line = lines[lineIdx];
          if (/^```/.test(line.trim())) {
            inCode = !inCode;
            continue;
          }
          if (!inCode && /^!\[[^\]]*\]\(bbox:[^)]+\)$/.test(line.trim())) {
            const figItem = qFigs[figCursor++];
            const croppedData = typeof figItem === 'string' ? figItem : (figItem && figItem.dataUrl);
            const widthPct = (figItem && figItem.widthPct) ? Math.max(25, Math.min(150, Number(figItem.widthPct))) : 100;
            const parsedFig = parseDataUrlImage(croppedData);
            if (parsedFig) {
              const targetMaxW = Math.min(600, Math.round(540 * (widthPct / 100)));
              const targetMaxH = Math.round(420 * (widthPct / 100));
              qParaConfigs.push({
                alignment: AlignmentType.CENTER,
                spacing: { before: 60, after: 100 },
                children: [new ImageRun({ data: parsedFig.buffer, type: parsedFig.type, transformation: fitWordImgSize(parsedFig, Math.max(120, targetMaxW), Math.max(100, targetMaxH)) })]
              });
              embeddedInlineFig = true;
            }
            continue;
          }
          if (!inCode) {
            const mdTbl = extractMdTbl(lineIdx);
            if (mdTbl) {
              const colPct = Math.floor(100 / mdTbl.colCount);
              const tableRows = mdTbl.rows.map((r, ri) => new TableRow({
                cantSplit: true,
                children: r.map(cell => new TableCell({
                  width: { size: colPct, type: WidthType.PERCENTAGE },
                  borders: gridCellBorders,
                  margins: { top: 40, bottom: 40, left: 60, right: 60 },
                  children: [new Paragraph({
                    alignment: AlignmentType.CENTER,
                    spacing: { after: 0 },
                    keepLines: true,
                    children: buildDocxRichRuns(cell, { bold: ri === 0, size: 19, font: 'SimSun', color: '000000' })
                  })]
                }))
              }));
              qParaConfigs.push({
                __node: new Table({
                  width: { size: 100, type: WidthType.PERCENTAGE },
                  rows: tableRows
                })
              });
              lineIdx = mdTbl.endIdx - 1;
              continue;
            }
            const optBlock = extractOptBlock(lineIdx);
            if (optBlock) {
              const buildOptCell = (item) => {
                const paras = item
                  ? item.lines.map(sub => new Paragraph({
                    spacing: { after: 40 },
                    keepLines: true,
                    children: buildDocxRichRuns(sub, { size: 21, font: 'SimSun', color: '000000' }, true)
                  }))
                  : [new Paragraph({ children: [] })];
                return new TableCell({
                  width: { size: 50, type: WidthType.PERCENTAGE },
                  borders: cellBorders,
                  margins: { top: 20, bottom: 20, left: 0, right: 120 },
                  children: paras
                });
              };
              const tableRows = [];
              for (let p = 0; p < optBlock.items.length; p += 2) {
                tableRows.push(new TableRow({
                  cantSplit: true,
                  children: [buildOptCell(optBlock.items[p]), buildOptCell(optBlock.items[p + 1] || null)]
                }));
              }
              qParaConfigs.push({
                __node: new Table({
                  width: { size: 100, type: WidthType.PERCENTAGE },
                  borders: { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder, insideHorizontal: noBorder, insideVertical: noBorder },
                  rows: tableRows
                })
              });
              lineIdx = optBlock.endIdx - 1;
              continue;
            }
          }
          if (inCode) {
            const boxMatch = line.match(/^([ \t]*)\[方框(?:[：:]([^\]]*))?\][ \t]*$/);
            if (boxMatch) {
              const leadSpaces = boxMatch[1].replace(/\t/g, '    ');
              const label = (boxMatch[2] || '').trim();
              const padCount = Math.max(10, Math.floor((22 - label.length) / 2));
              const innerText = label
                ? `${'\u00A0'.repeat(padCount)}${label}${'\u00A0'.repeat(padCount)}`
                : '\u00A0'.repeat(24);
              const runs = [];
              if (leadSpaces) {
                runs.push(new TextRun({ text: '\u00A0'.repeat(leadSpaces.length), size: 19, font: 'Consolas', color: '000000' }));
              }
              runs.push(new TextRun({
                text: innerText,
                size: 19,
                font: 'Consolas',
                color: '000000',
                border: { style: BorderStyle.SINGLE, size: 8, space: 2, color: '000000' }
              }));
              qParaConfigs.push({
                spacing: { before: 40, after: 50 },
                indent: { left: 360 },
                children: runs
              });
            } else {
              const ulRe = /(?:_{2,}[ \t]*([（(]?\d+[)）]|[①-⑩])[ \t]*_{2,})|(?:\[(?:下划线|填空)[：:]([^\]]+)\])/g;
              const indented = line.replace(/^ +/, m => '\u00A0'.repeat(m.length));
              if (ulRe.test(indented)) {
                ulRe.lastIndex = 0;
                const runs = [];
                let lastPos = 0;
                let m;
                while ((m = ulRe.exec(indented)) !== null) {
                  if (m.index > lastPos) {
                    runs.push(new TextRun({ text: indented.slice(lastPos, m.index), size: 19, font: 'Consolas', color: '000000' }));
                  }
                  const lbl = (m[1] || m[2] || '').trim();
                  runs.push(new TextRun({
                    text: `\u00A0\u00A0\u00A0\u00A0${lbl}\u00A0\u00A0\u00A0\u00A0`,
                    size: 19,
                    font: 'Consolas',
                    color: '000000',
                    underline: { type: UnderlineType.SINGLE, color: '000000' }
                  }));
                  lastPos = m.index + m[0].length;
                }
                if (lastPos < indented.length) {
                  runs.push(new TextRun({ text: indented.slice(lastPos), size: 19, font: 'Consolas', color: '000000' }));
                }
                qParaConfigs.push({
                  spacing: { after: 30 },
                  indent: { left: 360 },
                  children: runs
                });
              } else {
                qParaConfigs.push({
                  spacing: { after: 30 },
                  indent: { left: 360 },
                  children: [new TextRun({ text: indented || ' ', size: 19, font: 'Consolas', color: '000000' })]
                });
              }
            }
          } else {
            const isCentered = /^\s*(?:<div\s+style="\s*text-align\s*:\s*center\s*;?\s*"\s*>|<p\s+(?:align="center"|style="\s*text-align\s*:\s*center\s*;?\s*")\s*>|<center>)/i.test(line);
            const paraAlign = isCentered ? { alignment: AlignmentType.CENTER } : {};
            qParaConfigs.push({
              ...paraAlign,
              spacing: { after: 60 },
              children: buildDocxRichRuns(line, { size: 21, font: 'SimSun', color: '000000' })
            });
          }
        }
      }

      const img = (!embeddedInlineFig && !(q.text && q.text.trim())) ? parseDataUrlImage(q.image) : null;
      if (img) {
        qParaConfigs.push({
          alignment: AlignmentType.CENTER,
          spacing: { before: 60, after: 120 },
          children: [new ImageRun({ data: img.buffer, type: img.type, transformation: fitWordImgSize(img, 550, 440) })]
        });
      }

      if (opts.showAnswer) {
        if (q.answer && q.answer.trim()) {
          qParaConfigs.push({
            spacing: { before: 80, after: 60 },
            children: [
              new TextRun({ text: '【参考答案】', bold: true, size: 20, color: '059669', font: 'Microsoft YaHei' }),
              ...buildDocxRichRuns(q.answer.trim(), { size: 20, color: '0F172A', font: 'SimSun' })
            ]
          });
        }
        const ansImg = parseDataUrlImage(q.answer_image);
        if (ansImg) {
          qParaConfigs.push({
            alignment: AlignmentType.CENTER,
            spacing: { before: 40, after: 80 },
            children: [new ImageRun({ data: ansImg.buffer, type: ansImg.type, transformation: fitWordImgSize(ansImg, 480, 320) })]
          });
        }
        if (q.analysis && q.analysis.trim()) {
          qParaConfigs.push({
            spacing: { before: 40, after: 140 },
            children: [
              new TextRun({ text: '【题目理解】', bold: true, size: 19, color: '2563EB', font: 'Microsoft YaHei' }),
              ...buildDocxRichRuns(q.analysis.trim(), { size: 19, color: '334155', font: 'SimSun' })
            ]
          });
        }
      }

      qParaConfigs.forEach((cfg, pIdx) => {
        if (cfg.__node) {
          children.push(cfg.__node);
        } else {
          children.push(new Paragraph({
            ...cfg,
            keepLines: true,
            keepNext: pIdx < qParaConfigs.length - 1
          }));
        }
      });
    });

    const marginTwip = Math.round((Number(opts.margin) || 18) * 56.7);
    const doc = new Document({
      sections: [{
        properties: {
          page: {
            size: opts.pageSize === 'letter' ? { width: 12240, height: 15840 } : { width: 11906, height: 16838 },
            margin: { top: marginTwip, right: marginTwip, bottom: marginTwip, left: marginTwip }
          }
        },
        children
      }]
    });

    const buffer = await Packer.toBuffer(doc);
    const safeFileName = encodeURIComponent(`${finalFile.replace(/[\\/:*?"<>|]/g, '_')}.docx`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${safeFileName}`);
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: '导出 Word 失败：' + err.message });
  }
});

module.exports = router;
