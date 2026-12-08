const express = require('express');
const path = require('path');
const { db } = require('./db/database');
const { seed } = require('./db/seed');
const { seedZhiti } = require('./db/zhiti-seed');
const { syncBankOnStartup } = require('./db/bank-sync');
const zhitiRouter = require('./routes/zhiti');

// Auto-seed if database has no lessons yet
const existingCount = db.prepare('SELECT COUNT(*) AS cnt FROM lessons').get().cnt;
if (existingCount === 0) {
  seed();
}
seedZhiti();
syncBankOnStartup();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, filePath) {
    if (/\.(html|js|css)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

// 离线挂载知题所需前端库（KaTeX / PDF.js + WASM/CMap/字体 / docx-preview / JSZip / pdf-lib / PptxGenJS）
app.use('/vendor/katex', express.static(path.join(__dirname, 'node_modules/katex/dist')));
app.use('/vendor/pdfjs', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/build')));
app.use('/vendor/pdfjs-wasm', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/wasm')));
app.use('/vendor/pdfjs-cmaps', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/cmaps')));
app.use('/vendor/pdfjs-fonts', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/standard_fonts')));
app.use('/vendor/pdfjs-iccs', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/iccs')));
app.use('/vendor/docx-preview', express.static(path.join(__dirname, 'node_modules/docx-preview/dist')));
app.use('/vendor/jszip', express.static(path.join(__dirname, 'node_modules/jszip/dist')));
app.use('/vendor/pdf-lib', express.static(path.join(__dirname, 'node_modules/pdf-lib/dist')));
app.use('/vendor/pptxgenjs', express.static(path.join(__dirname, 'node_modules/pptxgenjs/dist')));

app.use('/api/zhiti', zhitiRouter);

// Helper to parse JSON safely
function safeParse(str, fallback = []) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

// GET /api/overview - Portal summary statistics
app.get('/api/overview', (req, res) => {
  const subjects = db.prepare('SELECT * FROM subjects').all();
  const statsBySubject = {};

  for (const subj of subjects) {
    const lessonStats = db.prepare(`
      SELECT
        COUNT(l.id) AS total_lessons,
        COALESCE(SUM(CASE WHEN p.completed = 1 THEN 1 ELSE 0 END), 0) AS completed_lessons,
        COALESCE(SUM(CASE WHEN p.bookmarked = 1 THEN 1 ELSE 0 END), 0) AS bookmarked_lessons,
        COALESCE(SUM(p.animation_runs), 0) AS animation_runs,
        COALESCE(AVG(CASE WHEN p.quiz_attempts > 0 THEN p.best_score END), 0) AS avg_score
      FROM lessons l
      LEFT JOIN study_progress p ON l.id = p.lesson_id
      WHERE l.subject_id = ?
    `).get(subj.id);

    const categories = db.prepare(`
      SELECT id, name, code FROM categories WHERE subject_id = ? ORDER BY sort_order ASC
    `).all(subj.id);

    statsBySubject[subj.id] = {
      ...subj,
      categories,
      stats: {
        totalLessons: lessonStats.total_lessons,
        completedLessons: lessonStats.completed_lessons,
        bookmarkedLessons: lessonStats.bookmarked_lessons,
        animationRuns: lessonStats.animation_runs,
        avgScore: Math.round(lessonStats.avg_score || 0)
      }
    };
  }

  const zhitiStats = {
    papersCount: db.prepare('SELECT COUNT(*) AS c FROM zt_papers').get().c,
    questionsCount: db.prepare('SELECT COUNT(*) AS c FROM zt_questions').get().c,
    knowledgeCount: db.prepare('SELECT COUNT(*) AS c FROM zt_knowledge_points').get().c
  };

  res.json({ subjects: statsBySubject, zhitiStats });
});

// GET /api/subjects/:subjectId/curriculum
app.get('/api/subjects/:subjectId/curriculum', (req, res) => {
  const { subjectId } = req.params;
  const subject = db.prepare('SELECT * FROM subjects WHERE id = ?').get(subjectId);
  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  const categories = db.prepare(`
    SELECT * FROM categories WHERE subject_id = ? ORDER BY sort_order ASC
  `).all(subjectId);

  const lessons = db.prepare(`
    SELECT
      l.id, l.subject_id, l.category_id, l.title, l.subtitle,
      l.exam_weight, l.difficulty, l.animation_type, l.summary, l.sort_order,
      COALESCE(p.completed, 0) AS completed,
      COALESCE(p.best_score, 0) AS best_score,
      COALESCE(p.quiz_attempts, 0) AS quiz_attempts,
      COALESCE(p.animation_runs, 0) AS animation_runs,
      COALESCE(p.bookmarked, 0) AS bookmarked,
      (SELECT COUNT(*) FROM quizzes q WHERE q.lesson_id = l.id) AS quiz_count
    FROM lessons l
    LEFT JOIN study_progress p ON l.id = p.lesson_id
    WHERE l.subject_id = ?
    ORDER BY l.sort_order ASC
  `).all(subjectId);

  const grouped = categories.map(cat => ({
    ...cat,
    lessons: lessons.filter(l => l.category_id === cat.id)
  }));

  res.json({ subject, categories: grouped });
});

// GET /api/lessons/:lessonId
app.get('/api/lessons/:lessonId', (req, res) => {
  const { lessonId } = req.params;
  const lesson = db.prepare('SELECT * FROM lessons WHERE id = ?').get(lessonId);
  if (!lesson) {
    return res.status(404).json({ error: 'Lesson not found' });
  }

  const progress = db.prepare('SELECT * FROM study_progress WHERE lesson_id = ?').get(lessonId) || {
    lesson_id: lessonId,
    completed: 0,
    best_score: 0,
    quiz_attempts: 0,
    animation_runs: 0,
    bookmarked: 0
  };

  const quizzes = db.prepare(`
    SELECT id, question, options, source_tag FROM quizzes WHERE lesson_id = ? ORDER BY id ASC
  `).all(lessonId).map(q => ({
    ...q,
    options: safeParse(q.options, [])
  }));

  const notes = db.prepare(`
    SELECT id, content, updated_at FROM notes WHERE lesson_id = ? ORDER BY updated_at DESC, id DESC
  `).all(lessonId);

  res.json({
    lesson: {
      ...lesson,
      key_points: safeParse(lesson.key_points, []),
      exam_tips: safeParse(lesson.exam_tips, [])
    },
    progress,
    quizzes,
    notes
  });
});

// POST /api/lessons/:lessonId/progress
app.post('/api/lessons/:lessonId/progress', (req, res) => {
  const { lessonId } = req.params;
  const lesson = db.prepare('SELECT id FROM lessons WHERE id = ?').get(lessonId);
  if (!lesson) {
    return res.status(404).json({ error: 'Lesson not found' });
  }

  const { completed, bookmarked, incrementAnimation } = req.body || {};

  db.prepare(`
    INSERT INTO study_progress (lesson_id) VALUES (?)
    ON CONFLICT(lesson_id) DO NOTHING
  `).run(lessonId);

  if (typeof completed === 'boolean') {
    db.prepare(`
      UPDATE study_progress SET completed = ?, updated_at = CURRENT_TIMESTAMP WHERE lesson_id = ?
    `).run(completed ? 1 : 0, lessonId);
  }
  if (typeof bookmarked === 'boolean') {
    db.prepare(`
      UPDATE study_progress SET bookmarked = ?, updated_at = CURRENT_TIMESTAMP WHERE lesson_id = ?
    `).run(bookmarked ? 1 : 0, lessonId);
  }
  if (incrementAnimation) {
    db.prepare(`
      UPDATE study_progress SET animation_runs = animation_runs + 1, updated_at = CURRENT_TIMESTAMP WHERE lesson_id = ?
    `).run(lessonId);
  }

  const updated = db.prepare('SELECT * FROM study_progress WHERE lesson_id = ?').get(lessonId);
  res.json({ progress: updated });
});

// POST /api/lessons/:lessonId/quiz-submit
app.post('/api/lessons/:lessonId/quiz-submit', (req, res) => {
  const { lessonId } = req.params;
  const { answers } = req.body || {}; // { [quizId]: selectedIndex }
  if (!answers || typeof answers !== 'object') {
    return res.status(400).json({ error: 'Invalid answers payload' });
  }

  const quizzes = db.prepare('SELECT * FROM quizzes WHERE lesson_id = ? ORDER BY id ASC').all(lessonId);
  if (quizzes.length === 0) {
    return res.status(404).json({ error: 'No quizzes found for this lesson' });
  }

  let correctCount = 0;
  const results = quizzes.map(q => {
    const selected = answers[String(q.id)];
    const isCorrect = Number(selected) === q.answer_index;
    if (isCorrect) correctCount++;
    return {
      id: q.id,
      selected: selected === undefined ? null : Number(selected),
      correctIndex: q.answer_index,
      isCorrect,
      explanation: q.explanation
    };
  });

  const score = Math.round((correctCount / quizzes.length) * 100);

  db.prepare(`
    INSERT INTO study_progress (lesson_id, best_score, quiz_attempts, completed)
    VALUES (?, ?, 1, ?)
    ON CONFLICT(lesson_id) DO UPDATE SET
      best_score = MAX(best_score, excluded.best_score),
      quiz_attempts = quiz_attempts + 1,
      completed = CASE WHEN excluded.best_score >= 100 THEN 1 ELSE completed END,
      updated_at = CURRENT_TIMESTAMP
  `).run(lessonId, score, score >= 100 ? 1 : 0);

  const progress = db.prepare('SELECT * FROM study_progress WHERE lesson_id = ?').get(lessonId);
  res.json({ score, correctCount, total: quizzes.length, results, progress });
});

// POST /api/lessons/:lessonId/notes
app.post('/api/lessons/:lessonId/notes', (req, res) => {
  const { lessonId } = req.params;
  const content = (req.body && typeof req.body.content === 'string') ? req.body.content.trim() : '';
  if (!content) {
    return res.status(400).json({ error: '笔记内容不能为空' });
  }

  const lesson = db.prepare('SELECT id FROM lessons WHERE id = ?').get(lessonId);
  if (!lesson) {
    return res.status(404).json({ error: 'Lesson not found' });
  }

  const info = db.prepare('INSERT INTO notes (lesson_id, content) VALUES (?, ?)').run(lessonId, content);
  const note = db.prepare('SELECT id, content, updated_at FROM notes WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ note });
});

// DELETE /api/notes/:noteId
app.delete('/api/notes/:noteId', (req, res) => {
  const { noteId } = req.params;
  db.prepare('DELETE FROM notes WHERE id = ?').run(Number(noteId));
  res.json({ deleted: true });
});

// GET /api/search?q=...
app.get('/api/search', (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) {
    return res.json({ results: [] });
  }
  const like = `%${q}%`;
  const results = db.prepare(`
    SELECT id, subject_id, title, subtitle, exam_weight
    FROM lessons
    WHERE title LIKE ? OR subtitle LIKE ? OR summary LIKE ? OR code_snippet LIKE ?
    ORDER BY subject_id, sort_order ASC
    LIMIT 12
  `).all(like, like, like, like);
  res.json({ results });
});

// SPA fallback
app.get(['/', '/it', '/it/:lessonId', '/gt', '/gt/:lessonId', '/bank', '/bank/:subtab'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`浙江高中技术原理动画学习平台已启动：http://localhost:${PORT}`);
  });
}

module.exports = app;
