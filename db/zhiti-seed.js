const { db } = require('./database');

const DEFAULT_AI_SETTINGS = {
  provider: process.env.AI_PROVIDER || 'qwen',
  baseUrl: process.env.AI_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  model: process.env.AI_MODEL || 'qwen-plus',
  visionModel: process.env.AI_VISION_MODEL || 'qwen-vl-max',
  apiKey: process.env.AI_API_KEY || '',
  temperature: 0.3
};

const DEFAULT_KNOWLEDGE_POINTS = [
  // 信息技术
  { name: 'Python序列切片', subject: '信息技术' },
  { name: '循环与分支控制', subject: '信息技术' },
  { name: '函数递归与调用栈', subject: '信息技术' },
  { name: '数组与链表', subject: '信息技术' },
  { name: '二维列表模拟链表', subject: '信息技术' },
  { name: '栈与队列', subject: '信息技术' },
  { name: '二叉树遍历与性质', subject: '信息技术' },
  { name: '冒泡与选择排序', subject: '信息技术' },
  { name: '对分查找', subject: '信息技术' },
  { name: '信息编码与数制转换', subject: '信息技术' },
  // 通用技术
  { name: '金工锯割与锉削', subject: '通用技术' },
  { name: '台钻钻孔与攻丝', subject: '通用技术' },
  { name: '木工榫卯结构', subject: '通用技术' },
  { name: '构件受力分析', subject: '通用技术' },
  { name: '三视图尺寸标注', subject: '通用技术' },
  { name: '流程与系统优化', subject: '通用技术' },
  { name: '闭环控制系统', subject: '通用技术' },
  { name: '三极管开关电路', subject: '通用技术' },
  { name: '光控与温控电路', subject: '通用技术' },
  { name: '数字逻辑门与比较器', subject: '通用技术' }
];

const SAMPLE_QUESTIONS = [
  {
    subject: '信息技术',
    question_type: '单选题',
    difficulty: 3,
    text: '【浙江选考样题】使用二维列表 `data` 模拟单向链表（`data[p][0]` 存数据，`data[p][1]` 存后继指针，$-1$ 表示链表尾）。若要在节点 $p$ 之后插入新节点 $q$，以下 Python 语句顺序正确的是（ ）\nA. data[p][1] = q; data[q][1] = data[p][1]\nB. data[q][1] = data[p][1]; data[p][1] = q\nC. data[q][1] = p; data[p][1] = q\nD. data[p][1] = data[q][1]; data[q][1] = p',
    answer: 'B',
    analysis: '（1）考查的核心知识点：单向链表的节点插入与二维列表指针域模拟。\n（2）涉及的情境/模型：离散内存节点间的单向指针串联模型。\n（3）解题关键思路：遵循“先连后、再断前”原则，必须先令新节点 $q$ 的指针域指向 $p$ 原来的后继 `data[p][1]`，再将 $p$ 的指针域更新为 $q$，防止后继链丢失。',
    knowledge: ['数组与链表', '二维列表模拟链表']
  },
  {
    subject: '信息技术',
    question_type: '填空题',
    difficulty: 4,
    text: '【浙江选考样题】在含 $n = 60$ 个升序不同元素的数组中使用标准对分查找（循环条件 `i <= j`，中点 $m = \\lfloor (i+j)/2 \\rfloor$），查找任意元素最多需要比较 ______ 次；若查找失败退出循环，此时指针 $i$ 与 $j$ 满足关系式 ______ 。',
    answer: '6；$i = j + 1$（或 $i > j$）',
    analysis: '（1）考查的核心知识点：对分查找的时间复杂度与终止边界条件。\n（2）涉及的情境/模型：有序表二分判定树模型。\n（3）解题关键思路：最大比较次数为 $\\lfloor \\log_2 n \\rfloor + 1 = \\lfloor \\log_2 60 \\rfloor + 1 = 5 + 1 = 6$ 次；每次更新为 $m+1$ 或 $m-1$，退出时必有 $i = j + 1$。',
    knowledge: ['对分查找']
  },
  {
    subject: '通用技术',
    question_type: '单选题',
    difficulty: 4,
    text: '【浙江选考样题】在由上偏置电位器 $R_p$、下偏置负特性光敏电阻 $R_g$、NPN 三极管 $V_1$ 与继电器 $J$ 组成的光控路灯电路中，基极分压近似满足 $U_b = V_{cc} \\cdot \\frac{R_g}{R_p + R_g}$。若希望天“更暗一些”路灯才点亮，且保护三极管免受线圈断电高压击穿，下列措施正确的是（ ）\nA. 调大 $R_p$，并在继电器线圈两端反向并联二极管\nB. 调小 $R_p$，并在继电器线圈两端正向并联二极管\nC. 调大 $R_p$，并将继电器移至发射极回路\nD. 调小 $R_p$，并串联限流电阻',
    answer: 'A',
    analysis: '（1）考查的核心知识点：光敏电阻分压阈值调节、NPN 三极管开关状态及继电器续流保护。\n（2）涉及的情境/模型：电子控制光控夜灯闭环/开关电路。\n（3）解题关键思路：天更暗时临界 $R_g$ 增大，保持 $U_b \\approx 0.7\\text{V}$ 不变需同步调大 $R_p$；继电器线圈断电产生反向自感电动势，须反向并联续流二极管提供泄放回路。',
    knowledge: ['三极管开关电路', '光控与温控电路']
  },
  {
    subject: '通用技术',
    question_type: '解答题',
    difficulty: 3,
    text: '【浙江选考样题】现需在 $5\\text{mm}$ 厚 Q235 钢板上加工一个 $M6$ 内螺纹通孔，并修整钢板外缘锯割毛刺。\n（1）写出钻孔与攻丝的规范加工流程，并说明底孔直径应取约多少毫米；\n（2）简述平锉推锉时左右手压力变化规律及攻丝排屑动作。',
    answer: '（1）流程：划线 → 样冲冲眼 → 平口钳夹紧工件 → 台钻钻 $\\varphi 5\\text{mm}$ 底孔 → 倒角 → 用 $M6$ 丝锥攻丝（注意戴护目镜、禁戴手套）。\n（2）推锉时左手压力由大变小、右手压力由小变大，回拉不加压；攻丝时每正转 $1/2$ 圈需反转 $1/4$ 圈断屑排屑并加机油润滑。',
    analysis: '（1）考查的核心知识点：金工钻孔、攻丝底孔计算与平锉力矩平衡工艺规范。\n（2）涉及的情境/模型：金属零件冷加工实操工艺流程。\n（3）解题关键思路：牢记钢件攻丝底孔 $d \\approx D - P$（M6 取 $5\\text{mm}$），平锉靠动态力矩平衡保平面度，攻丝正反转防丝锥折断。',
    knowledge: ['金工锯割与锉削', '台钻钻孔与攻丝']
  }
];

function seedZhiti() {
  const insSetting = db.prepare(`
    INSERT INTO zt_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO NOTHING
  `);
  insSetting.run('ai', JSON.stringify(DEFAULT_AI_SETTINGS));

  const insKp = db.prepare(`
    INSERT INTO zt_knowledge_points (name, subject) VALUES (@name, @subject)
    ON CONFLICT(name, subject) DO NOTHING
  `);
  const txKp = db.transaction(() => {
    for (const kp of DEFAULT_KNOWLEDGE_POINTS) insKp.run(kp);
  });
  txKp();

  const qCount = db.prepare('SELECT COUNT(*) AS cnt FROM zt_questions').get().cnt;
  if (qCount === 0) {
    const insPaper = db.prepare(`
      INSERT INTO zt_papers (title, year, subject, grade, page_count, source_name, source_type)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const p1 = insPaper.run('浙江省高中技术选考核心样题集（内置示例）', 2026, '信息技术', '高三', 1, 'builtin-sample', 'pdf').lastInsertRowid;

    const insQ = db.prepare(`
      INSERT INTO zt_questions (paper_id, subject, text, answer, difficulty, question_type, knowledge, analysis, sort_order)
      VALUES (@paper_id, @subject, @text, @answer, @difficulty, @question_type, @knowledge, @analysis, @sort_order)
    `);
    const txQ = db.transaction(() => {
      SAMPLE_QUESTIONS.forEach((q, idx) => {
        insQ.run({
          paper_id: p1,
          subject: q.subject,
          text: q.text,
          answer: q.answer,
          difficulty: q.difficulty,
          question_type: q.question_type,
          knowledge: JSON.stringify(q.knowledge),
          analysis: q.analysis,
          sort_order: idx + 1
        });
      });
    });
    txQ();
  }
}

module.exports = { seedZhiti, DEFAULT_AI_SETTINGS };
