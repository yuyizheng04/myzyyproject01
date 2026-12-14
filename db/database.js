const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const PAPERS_DIR = path.join(DATA_DIR, 'papers');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(PAPERS_DIR)) {
  fs.mkdirSync(PAPERS_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'zj_tech.db');
const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS subjects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      subtitle TEXT NOT NULL,
      description TEXT NOT NULL,
      theme_color TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL,
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (subject_id) REFERENCES subjects(id)
    );

    CREATE TABLE IF NOT EXISTS lessons (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL,
      exam_weight TEXT NOT NULL,
      difficulty INTEGER NOT NULL DEFAULT 2,
      animation_type TEXT NOT NULL,
      summary TEXT NOT NULL,
      key_points TEXT NOT NULL,
      code_snippet TEXT NOT NULL DEFAULT '',
      exam_tips TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (subject_id) REFERENCES subjects(id),
      FOREIGN KEY (category_id) REFERENCES categories(id)
    );

    CREATE TABLE IF NOT EXISTS quizzes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lesson_id TEXT NOT NULL,
      question TEXT NOT NULL,
      options TEXT NOT NULL,
      answer_index INTEGER NOT NULL,
      explanation TEXT NOT NULL,
      source_tag TEXT NOT NULL DEFAULT '浙江选考模拟',
      FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS study_progress (
      lesson_id TEXT PRIMARY KEY,
      completed INTEGER NOT NULL DEFAULT 0,
      best_score INTEGER NOT NULL DEFAULT 0,
      quiz_attempts INTEGER NOT NULL DEFAULT 0,
      animation_runs INTEGER NOT NULL DEFAULT 0,
      bookmarked INTEGER NOT NULL DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lesson_id TEXT NOT NULL,
      content TEXT NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE
    );

    -- ================= 知题（ZhiTi）智能题库集成表 =================
    CREATE TABLE IF NOT EXISTS zt_papers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      year INTEGER NOT NULL DEFAULT 2026,
      subject TEXT NOT NULL DEFAULT '信息技术',
      grade TEXT NOT NULL DEFAULT '高三',
      page_count INTEGER NOT NULL DEFAULT 1,
      source_name TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'pdf',
      file_path TEXT NOT NULL DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS zt_questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      paper_id INTEGER,
      subject TEXT NOT NULL DEFAULT '信息技术',
      image TEXT NOT NULL DEFAULT '',
      regions TEXT NOT NULL DEFAULT '[]',
      text TEXT NOT NULL DEFAULT '',
      answer TEXT NOT NULL DEFAULT '',
      answer_image TEXT NOT NULL DEFAULT '',
      answer_blocks TEXT NOT NULL DEFAULT '[]',
      difficulty INTEGER NOT NULL DEFAULT 3,
      question_type TEXT NOT NULL DEFAULT '单选题',
      knowledge TEXT NOT NULL DEFAULT '[]',
      analysis TEXT NOT NULL DEFAULT '',
      analysis_done INTEGER NOT NULL DEFAULT 0,
      analyzed_at TEXT NOT NULL DEFAULT '',
      content_blocks TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (paper_id) REFERENCES zt_papers(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS zt_knowledge_points (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '信息技术',
      parent_id INTEGER,
      UNIQUE(name, subject)
    );

    CREATE TABLE IF NOT EXISTS zt_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zt_question_sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      question_ids TEXT NOT NULL DEFAULT '[]',
      export_opts TEXT NOT NULL DEFAULT '{}',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // 兼容旧版数据库平滑迁移：补充已解析标记列
  const qCols = db.prepare('PRAGMA table_info(zt_questions)').all().map(c => c.name);
  if (!qCols.includes('analysis_done')) {
    db.exec('ALTER TABLE zt_questions ADD COLUMN analysis_done INTEGER NOT NULL DEFAULT 0');
  }
  if (!qCols.includes('analyzed_at')) {
    db.exec("ALTER TABLE zt_questions ADD COLUMN analyzed_at TEXT NOT NULL DEFAULT ''");
  }
}

initSchema();

module.exports = { db, initSchema, DB_PATH, DATA_DIR, PAPERS_DIR };
