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
  BorderStyle
} = require('docx');
const { db, DB_PATH, PAPERS_DIR } = require('../db/database');
const { seedZhiti, DEFAULT_AI_SETTINGS } = require('../db/zhiti-seed');
const {
  safeExportBankSnapshot,
  importBankSnapshot,
  getBankSyncStatus
} = require('../db/bank-sync');

const router = express.Router();

// Multer storage for uploaded PDF / DOCX / Image papers
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, PAPERS_DIR),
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

function formatQuestionRow(row) {
  if (!row) return null;
  return {
    ...row,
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
      const rawSse = await resp.text();
      let combined = '';
      let reasoning = '';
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

// ==================== 1. 试卷导入与管理 ====================
router.get('/papers', (req, res) => {
  const papers = db.prepare(`
    SELECT
      p.*,
      (SELECT COUNT(*) FROM zt_questions q WHERE q.paper_id = p.id) AS question_count
    FROM zt_papers p
    ORDER BY p.created_at DESC, p.id DESC
  `).all();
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

    const paper = db.prepare('SELECT *, 0 AS question_count FROM zt_papers WHERE id = ?').get(info.lastInsertRowid);
    safeExportBankSnapshot();
    res.status(201).json({ paper });
  } catch (err) {
    res.status(500).json({ error: '导入试卷失败：' + err.message });
  }
});

router.get('/papers/:id/file', (req, res) => {
  const paper = db.prepare('SELECT * FROM zt_papers WHERE id = ?').get(Number(req.params.id));
  if (!paper || !paper.file_path) {
    return res.status(404).json({ error: '未找到该试卷的本地原始文件' });
  }
  const fullPath = path.join(PAPERS_DIR, path.basename(paper.file_path));
  if (!fs.existsSync(fullPath)) {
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
    const fullPath = path.join(PAPERS_DIR, path.basename(paper.file_path));
    if (fs.existsSync(fullPath)) {
      try { fs.unlinkSync(fullPath); } catch (_) {}
    }
  }
  safeExportBankSnapshot();
  res.json({ deleted: true });
});

// ==================== 2. 智能题库 CRUD 与多维筛选 ====================
router.get('/questions', (req, res) => {
  const { q, subject, year, grade, question_type, difficulty, paper_id, knowledge, unrecognized } = req.query;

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

  const info = db.prepare(`
    INSERT INTO zt_questions (
      paper_id, subject, image, regions, text, answer, answer_image, answer_blocks,
      difficulty, question_type, knowledge, analysis, content_blocks, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
    (b.question_type || '单选题').trim(),
    JSON.stringify(knowledgeArr),
    b.analysis || '',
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
    b.analysis !== undefined ? b.analysis : existing.analysis,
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
  safeExportBankSnapshot();
  res.json({ deleted: true });
});

// ==================== 2.5 组卷篮 SQLite 持久化 ====================
router.get('/basket', (req, res) => {
  const row = db.prepare('SELECT value FROM zt_settings WHERE key = ?').get('export_basket');
  const saved = row ? safeParse(row.value, {}) : {};
  const existingIds = new Set(db.prepare('SELECT id FROM zt_questions').all().map(r => r.id));
  const selectedIds = Array.isArray(saved.selectedIds)
    ? saved.selectedIds.map(Number).filter(id => existingIds.has(id))
    : [];
  res.json({
    selectedIds,
    exportOpts: saved.exportOpts && typeof saved.exportOpts === 'object' ? saved.exportOpts : null
  });
});

router.put('/basket', (req, res) => {
  const b = req.body || {};
  const existingIds = new Set(db.prepare('SELECT id FROM zt_questions').all().map(r => r.id));
  const rawIds = Array.isArray(b.selectedIds) ? b.selectedIds.map(Number) : [];
  const seen = new Set();
  const selectedIds = [];
  for (const id of rawIds) {
    if (existingIds.has(id) && !seen.has(id)) {
      seen.add(id);
      selectedIds.push(id);
    }
  }
  const payload = {
    selectedIds,
    exportOpts: b.exportOpts && typeof b.exportOpts === 'object' ? b.exportOpts : undefined
  };
  db.prepare(`
    INSERT INTO zt_settings (key, value) VALUES ('export_basket', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(payload));
  safeExportBankSnapshot();
  res.json(payload);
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
  const stats = {
    papersCount: db.prepare('SELECT COUNT(*) AS c FROM zt_papers').get().c,
    questionsCount: db.prepare('SELECT COUNT(*) AS c FROM zt_questions').get().c,
    recognizedCount: db.prepare("SELECT COUNT(*) AS c FROM zt_questions WHERE TRIM(text) != ''").get().c,
    knowledgeCount: db.prepare('SELECT COUNT(*) AS c FROM zt_knowledge_points').get().c,
    dbPath: DB_PATH,
    papersDir: PAPERS_DIR
  };
  res.json({ ai, stats });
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

router.post('/clear', (req, res) => {
  const papers = db.prepare('SELECT file_path FROM zt_papers').all();
  papers.forEach(p => {
    if (p.file_path) {
      const fp = path.join(PAPERS_DIR, path.basename(p.file_path));
      if (fs.existsSync(fp)) {
        try { fs.unlinkSync(fp); } catch (_) {}
      }
    }
  });
  db.prepare('DELETE FROM zt_questions').run();
  db.prepare('DELETE FROM zt_papers').run();
  db.prepare("DELETE FROM zt_settings WHERE key = 'export_basket'").run();
  if (req.body && req.body.restoreSamples) {
    seedZhiti();
  }
  safeExportBankSnapshot();
  res.json({ cleared: true });
});

// ==================== 3.5 脱敏题库云端同步接口 (bank-data/) ====================
router.get('/sync/status', (req, res) => {
  res.json(getBankSyncStatus());
});

router.post('/sync/export', (req, res) => {
  const result = safeExportBankSnapshot();
  if (!result) return res.status(500).json({ error: '导出题库快照失败' });
  res.json(result);
});

router.post('/sync/import', (req, res) => {
  try {
    const force = Boolean(req.body && req.body.force);
    const result = importBankSnapshot({ force });
    res.json(result);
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
      '2. 【符号准确】严格区分 Python 列表与切片使用的方括号 [...]（例如 s[:k]、[2,9,6,8,5,7,4]）与集合花括号 {...}，切勿把 [ ] 误识别为 { }，也不要遗漏冒号 :。',
      '3. 【公式规范】数学公式使用 LaTeX（行内 $...$，独立 $$...$$），但 Python 代码块内部禁止使用 $ 符号包裹。',
      '4. 【选项紧凑排版】选择题选项 A. B. C. D. 每个选项独占一行，选项与选项之间只用单个换行符紧挨排列，禁止在选项中间插入空行；选项标号后及中英文之间保持紧凑，不要额外加空格。',
      '5. 【配图与坐标】若题中包含电路图、流程图、三视图、机械结构图、表格等非文字图形，务必在图形对应位置单独输出一行：`![图示](bbox:x,y,w,h)`，其中 x,y 为图形左上角、w,h 为宽高的归一化坐标（范围 0.00~1.00，相对整张输入图片，可略留 0.02 边距防止裁掉元件符号和标号，例如 `![图示](bbox:0.55,0.12,0.42,0.72)`），不要只写文字描述。',
      '6. 看不清的字写成 □，不要随意猜测。'
    ].join('\n');

    const raw = await callAiChat(config, [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: [{ type: 'text', text: userPrompt }, { type: 'image_url', image_url: { url: imgData } }] }
    ], { model: (config.visionModel || '').trim() || config.model, temperature: 0, maxTokens: 4096, timeoutMs: 90000 });

    const plainText = compactRecognizedMarkdown(stripOuterMarkdownFence(raw));
    const blocks = [];

    let updated = null;
    if (questionId) {
      db.prepare('UPDATE zt_questions SET text = ?, content_blocks = ? WHERE id = ?')
        .run(plainText, JSON.stringify(blocks), Number(questionId));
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
    ], { model: (config.visionModel || '').trim() || config.model, temperature: 0, maxTokens: 4096, timeoutMs: 90000 });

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
      db.prepare('UPDATE zt_questions SET analysis = ? WHERE id = ?').run(analysis, Number(questionId));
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

function prettifyLatex(str) {
  const clean = (e) => String(e || '')
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/\\mathrm\{([^}]*)\}/g, '$1')
    .replace(/\\varphi/g, 'φ')
    .replace(/\\Omega/g, 'Ω')
    .replace(/\\mu/g, 'μ')
    .replace(/\\times/g, '×')
    .replace(/\\cdot/g, '·')
    .replace(/\\le/g, '≤')
    .replace(/\\ge/g, '≥')
    .replace(/\\neq/g, '≠')
    .replace(/\\approx/g, '≈')
    .replace(/\\pm/g, '±')
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)')
    .replace(/_\{([^}]*)\}/g, '$1')
    .replace(/\^\{([^}]*)\}/g, '^$1')
    .replace(/\\([a-zA-Z]+)/g, '$1')
    .trim();
  return String(str || '')
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, e) => clean(e))
    .replace(/\$([^$\n]+?)\$/g, (_, e) => clean(e));
}

router.post('/export/docx', async (req, res) => {
  try {
    const { questionIds, options, inlineFigures } = req.body || {};
    if (!Array.isArray(questionIds) || questionIds.length === 0) {
      return res.status(400).json({ error: '请至少选择一道题目导出' });
    }
    const opts = {
      title: '浙江高中技术选考精选试卷',
      subtitle: '郑老师的技术课 × 知题智能题库',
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
      const metaTag = `[${q.subject} · ${q.question_type} · 难度${'★'.repeat(q.difficulty || 3)}]`;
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
        q.text.split(/\r?\n/).forEach(line => {
          if (/^```/.test(line.trim())) {
            inCode = !inCode;
            return;
          }
          if (!inCode && /^!\[[^\]]*\]\(bbox:[^)]+\)$/.test(line.trim())) {
            const figItem = qFigs[figCursor++];
            const croppedData = typeof figItem === 'string' ? figItem : (figItem && figItem.dataUrl);
            const widthPct = (figItem && figItem.widthPct) ? Math.max(25, Math.min(100, Number(figItem.widthPct))) : 100;
            const parsedFig = parseDataUrlImage(croppedData);
            if (parsedFig) {
              const targetMaxW = Math.round(540 * (widthPct / 100));
              const targetMaxH = Math.round(420 * (widthPct / 100));
              qParaConfigs.push({
                alignment: AlignmentType.CENTER,
                spacing: { before: 60, after: 100 },
                children: [new ImageRun({ data: parsedFig.buffer, type: parsedFig.type, transformation: fitWordImgSize(parsedFig, Math.max(120, targetMaxW), Math.max(100, targetMaxH)) })]
              });
              embeddedInlineFig = true;
            }
            return;
          }
          if (inCode) {
            const indented = line.replace(/^ +/, m => '\u00A0'.repeat(m.length));
            qParaConfigs.push({
              spacing: { after: 30 },
              indent: { left: 360 },
              children: [new TextRun({ text: indented || ' ', size: 19, font: 'Consolas', color: '000000' })]
            });
          } else {
            qParaConfigs.push({
              spacing: { after: 60 },
              children: [new TextRun({ text: prettifyLatex(line), size: 21, font: 'SimSun', color: '000000' })]
            });
          }
        });
      }

      const img = !embeddedInlineFig ? parseDataUrlImage(q.image) : null;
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
              new TextRun({ text: prettifyLatex(q.answer.trim()), size: 20, color: '0F172A', font: 'SimSun' })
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
              new TextRun({ text: prettifyLatex(q.analysis.trim()), size: 19, color: '334155', font: 'SimSun' })
            ]
          });
        }
      }

      qParaConfigs.forEach((cfg, pIdx) => {
        children.push(new Paragraph({
          ...cfg,
          keepLines: true,
          keepNext: pIdx < qParaConfigs.length - 1
        }));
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
