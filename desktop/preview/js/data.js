/* 数据层：账号 / 班级学科 / 讲义与课件 / 名册 / 课件内容 / 对照表 / 构建步骤
   语义对齐仓库 web/classroom.js、desktop/*.js 与 docs/*。全部为脱敏模拟数据。
   SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
window.DATA = (function () {
  const FILE = 'https://file.5gzhike.com';
  const ow = path => 'https://view.ow365.cn/?furl=' + encodeURIComponent(FILE + path) + '&lang=zh-CN';

  /* ---------------- 账号（本机 DPAPI 保险库） ---------------- */
  const accounts = [
    { key: 'a-wangmin', name: '王敏', uid: '20481', school: '市实验初级中学', subject: '数学', authorized: true, note: '授权测试账号' },
    { key: 'a-chenyu', name: '陈宇', uid: '20492', school: '市实验初级中学', subject: '语文', authorized: false, note: '普通账号' },
    { key: 'a-liuxia', name: '刘霞', uid: '20503', school: '第二外国语学校', subject: '英语', authorized: false, expired: true, note: '会话已过期' },
  ];

  const classes = [
    { id: 90211, name: '八年级(3)班', grade: '八年级', test: true, size: 42 },
    { id: 90212, name: '八年级(5)班', grade: '八年级', test: false, size: 44 },
    { id: 90213, name: '九年级(1)班', grade: '九年级', test: false, size: 40 },
    { id: 90214, name: '高一(7)班', grade: '高一', test: false, size: 46 },
  ];
  const subjects = [
    { id: 3, name: '数学' }, { id: 2, name: '语文' }, { id: 4, name: '英语' },
    { id: 6, name: '物理' }, { id: 7, name: '化学' },
  ];
  /* 课堂专用班级接口：只返回该教师有课务关系的班级与学科 */
  const classSubjects = { 90211: [3, 6], 90212: [3], 90213: [3, 7], 90214: [3, 6, 7] };

  /* ---------------- 讲义：课堂列表 + 教学列表（跨接口补时间） ---------------- */
  const classroomHandouts = [
    { object_id: 710001, name: '19.2.2 一次函数的图象与性质', book_name: '人教版·八年级下册', update_time: '2026-12-02 19:41:08' },
    { object_id: 710002, name: '19.2.3 一次函数与方程、不等式', book_name: '人教版·八年级下册', update_time: null },
    { object_id: 710003, name: '函数的图象 · 课堂巩固练习', book_name: '校本资源', update_time: null },
    { object_id: 710004, name: '《岳阳楼记》精讲与背诵指导', book_name: '统编版·八年级上册', update_time: '2026-11-28 15:02:10' },
    { object_id: 710005, name: 'Unit 3 Reading: A Trip to the Countryside', book_name: '牛津译林·8A', update_time: null },
    { object_id: 710006, name: '4.2 光的折射', book_name: '人教版·八年级上册', update_time: '2026-11-30 10:20:00' },
  ];
  const teachingHandouts = [
    { object_id: 710002, update_time: '2026-12-01 08:12:33' },
    { object_id: 710005, update_time: '2026-12-02 21:05:44' },
    { object_id: 710001, update_time: '2026-12-02 19:41:08' },
  ];

  const M = (key, id, name, ext, size, path, deck, extra) => Object.assign({
    key, id, name, ext, size, deck,
    preview: ow(path), original: FILE + path, downloadable: true,
  }, extra || {});

  const materials = {
    710001: [
      M(0, 880101, '一次函数的图象与性质.pptx', '.pptx', 24_318_976, '/tea/handout/710001/lesson.pptx', 'math-fn', { animated: true, media: true }),
      M(1, 880102, '一次函数的图象与性质（导学稿）.pdf', '.pdf', 3_684_352, '/tea/handout/710001/guide.pdf', 'math-fn-pdf'),
      M(2, 880103, '课堂例题动画演示.ppsx', '.ppsx', 0, '/tea/handout/710001/demo.ppsx', 'math-fn', { animated: true, unknownSize: true }),
    ],
    710002: [
      M(0, 880201, '一次函数与方程不等式.ppt', '.ppt', 12_058_624, '/tea/handout/710002/lesson.ppt', 'math-eq'),
      M(1, 880202, '课后分层作业.pdf', '.pdf', 1_884_160, '/tea/handout/710002/homework.pdf', 'math-fn-pdf'),
    ],
    710003: [
      M(0, 880301, '课堂巩固练习.pptx', '.pptx', 8_126_464, '/tea/handout/710003/practice.pptx', 'math-fn', { corrupt: true }),
    ],
    710004: [
      M(0, 880401, '岳阳楼记精讲.pptx', '.pptx', 18_874_368, '/tea/handout/710004/yueyang.pptx', 'chinese'),
      M(1, 880402, '岳阳楼记原文与注释.pdf', '.pdf', 2_411_724, '/tea/handout/710004/text.pdf', 'chinese-pdf'),
    ],
    710005: [
      M(0, 880501, 'Unit3 Reading.pptx', '.pptx', 15_728_640, '/tea/handout/710005/reading.pptx', 'english'),
    ],
    710006: [
      M(0, 880601, '光的折射.pptx', '.pptx', 419_430_400, '/tea/handout/710006/refraction.pptx', 'physics', { oversize: true }),
      M(1, 880602, '光的折射（静态版）.pdf', '.pdf', 5_242_880, '/tea/handout/710006/refraction.pdf', 'physics'),
    ],
  };

  const questions = {
    710001: ['已知一次函数 y = 2x + 1，求它与 y 轴的交点坐标。',
      '若一次函数 y = kx + b 的图象经过第一、二、四象限，判断 k、b 的符号。',
      '把直线 y = -3x 向上平移 4 个单位，写出所得直线的解析式。'],
    710002: ['利用图象法解不等式 2x - 4 > 0。', '一次函数 y = 3x - 6 与 x 轴交点的横坐标是方程 ______ 的解。'],
    710003: ['画出 y = -x + 2 的图象并标出与两坐标轴的交点。'],
    710004: ['解释“先天下之忧而忧，后天下之乐而乐”的含义。', '“衔远山，吞长江”中“衔”“吞”二字的表达效果。'],
    710005: ['What did the writer do on the farm? Answer in one sentence.', 'Find two adjectives that describe the countryside.'],
    710006: ['光从空气斜射入水中时，折射角与入射角的大小关系是什么？'],
  };

  /* ---------------- 名册 ---------------- */
  const NAMES = ('陈嘉怡 李泽宇 王梓涵 刘思远 张若曦 杨浩然 赵欣妍 黄俊熙 周雨桐 吴承轩 徐子墨 孙悦然 马博文 朱静怡 胡一鸣 郭书瑶 何俊杰 高梓萱 林思聪 罗雨欣 '
    + '郑皓轩 梁诗涵 谢明轩 宋佳音 唐宇辰 许晴岚 韩子睿 冯乐瑶 邓思源 曹晨曦 彭嘉树 曾雅雯 肖宇航 田甜 董梓豪 袁可欣 潘志远 于梦琪 蒋亦凡 蔡欣然 余星辰 杜若彤').split(' ');
  function makeRoster(classId) {
    const cls = classes.find(c => c.id === classId) || classes[0];
    const r = FG.rng(classId * 7919);
    return NAMES.slice(0, cls.size).map((name, i) => ({
      id: classId * 100 + i + 1,
      name,
      online: r() > 0.14,
      points: Math.floor(r() * 14),
      group: (i % 7) + 1,
      device: r() > 0.2 ? '平板' : '未接入',
    }));
  }

  /* ---------------- 课件真实内容（Canvas 渲染） ---------------- */
  const decks = {
    'math-fn': {
      title: '19.2.2 一次函数的图象与性质', subject: '数学', animated: true,
      slides: [
        { kind: 'cover', kicker: '人教版 · 八年级下册 · 第十九章', title: '一次函数的图象与性质', sub: '19.2.2 · 第 1 课时', meta: '授课教师：王敏　　班级：八年级(3)班', notes: '开场 30 秒：回顾上节课的正比例函数，请两名学生说出 y=kx 的图象特征。' },
        { kind: 'bullets', title: '本节课学习目标', items: ['会用两点法画一次函数 y = kx + b 的图象', '理解 k 决定倾斜方向、b 决定与 y 轴交点', '能由图象判断函数经过的象限', '体会“数形结合”的思考方式'], aside: '重点：k、b 的几何意义\n难点：由图象反推符号', notes: '目标请学生齐读一遍，强调“由图象反推符号”是本节难点。' },
        { kind: 'formula', title: '知识回顾', formula: 'y = kx + b　（k ≠ 0）', lines: ['当 b = 0 时，y = kx 为正比例函数', '一次函数的图象是一条直线', '两点确定一条直线 → 只需描两个点'], notes: '提问：为什么 k 不能为 0？请学生举例说明。' },
        { kind: 'graph', title: '在同一坐标系中画出图象', series: [{ k: 2, b: 1, ci: 0, label: 'y = 2x + 1' }, { k: 2, b: -2, ci: 1, label: 'y = 2x − 2' }, { k: -1, b: 1, ci: 2, label: 'y = −x + 1' }], notes: '让学生观察三条直线：k 相同则平行，b 决定上下平移。此处发起一次快速作答。' },
        { kind: 'table', title: 'k、b 的符号与图象位置', head: ['k', 'b', '经过象限', '增减性'], rows: [['k > 0', 'b > 0', '一、二、三', 'y 随 x 增大而增大'], ['k > 0', 'b < 0', '一、三、四', 'y 随 x 增大而增大'], ['k < 0', 'b > 0', '一、二、四', 'y 随 x 增大而减小'], ['k < 0', 'b < 0', '二、三、四', 'y 随 x 增大而减小']], notes: '表格逐行揭示。请第 4 小组派代表总结规律。' },
        { kind: 'example', title: '例题 1', stem: '已知一次函数的图象经过点 A(0, 3) 与 B(2, −1)，求这个一次函数的解析式。', steps: ['设 y = kx + b', '代入 A(0, 3)：b = 3', '代入 B(2, −1)：2k + 3 = −1 → k = −2', '所以 y = −2x + 3'], answer: 'y = −2x + 3', notes: '留 90 秒让学生独立完成，用拍照作答收上来。' },
        { kind: 'media', title: '几何画板：拖动 k 与 b', caption: '嵌入演示视频 · 00:48', notes: '静态 PDF 放映无法播放该视频，需改用 Office 放映。', media: true },
        { kind: 'summary', title: '课堂小结', items: ['图象：一条直线，两点法作图', 'k：倾斜方向与增减性', 'b：与 y 轴交点 (0, b)', '平移：b 变化 → 上下平移'], homework: '课本 P93 练习 1、2；习题 19.2 第 4 题', notes: '下课前发起一次抢答巩固，随后生成课堂分析。' },
      ],
    },
    'math-fn-pdf': {
      title: '一次函数 · 导学稿（静态 PDF）', subject: '数学', animated: false,
      slides: [
        { kind: 'cover', kicker: '导学稿 · 静态 PDF', title: '一次函数的图象与性质', sub: '课前自主预习 · 课中巩固', meta: '八年级数学备课组', notes: 'PDF 由 LibreOffice 转换或直接下发，无动画与媒体。' },
        { kind: 'bullets', title: '预习任务', items: ['复习正比例函数 y = kx 的图象', '在坐标纸上描出 y = 2x + 1 的两点并连线', '写出你认为 b 的几何意义'], notes: '检查预习完成度。' },
        { kind: 'example', title: '巩固 1', stem: '直线 y = 3x − 6 与 x 轴、y 轴的交点坐标分别是多少？', steps: ['令 y = 0：3x − 6 = 0 → x = 2', '令 x = 0：y = −6'], answer: '(2, 0) 与 (0, −6)', notes: '请两位同学板演。' },
        { kind: 'table', title: '自我检测', head: ['题号', '考点', '自评'], rows: [['1', '两点法作图', '☆ ☆ ☆'], ['2', 'k、b 符号', '☆ ☆ ☆'], ['3', '图象平移', '☆ ☆ ☆']], notes: '课堂结尾回收自评。' },
      ],
    },
    'math-eq': {
      title: '19.2.3 一次函数与方程、不等式', subject: '数学', animated: true,
      slides: [
        { kind: 'cover', kicker: '人教版 · 八年级下册', title: '一次函数与方程、不等式', sub: '19.2.3 · 数形结合', meta: '授课教师：王敏', notes: '从函数观点重新看方程。' },
        { kind: 'formula', title: '核心联系', formula: 'kx + b = 0 ⇔ 图象与 x 轴交点', lines: ['kx + b > 0 ⇔ 图象在 x 轴上方的部分', 'kx + b < 0 ⇔ 图象在 x 轴下方的部分'], notes: '强调“交点横坐标”即方程的解。' },
        { kind: 'graph', title: '用图象解不等式', series: [{ k: 2, b: -4, ci: 3, label: 'y = 2x − 4' }], shade: true, notes: '阴影部分对应 2x − 4 > 0 的解集 x > 2。' },
        { kind: 'example', title: '例题', stem: '利用图象求不等式 −x + 3 ≥ 1 的解集。', steps: ['画 y = −x + 3', '作水平线 y = 1，交点 x = 2', '图象在 y = 1 上方（含交点）时 x ≤ 2'], answer: 'x ≤ 2', notes: '发起快速作答检验。' },
        { kind: 'summary', title: '小结', items: ['方程 → 交点', '不等式 → 图象上下位置', '数形结合能简化讨论'], homework: '习题 19.2 第 7、9 题', notes: '布置分层作业。' },
      ],
    },
    'chinese': {
      title: '《岳阳楼记》精讲与背诵指导', subject: '语文', animated: true,
      slides: [
        { kind: 'cover', kicker: '统编版 · 八年级上册 · 第三单元', title: '岳阳楼记', sub: '范仲淹 · 庆历六年', meta: '授课教师：陈宇', notes: '以“忧乐观”贯穿全课。' },
        { kind: 'quote', title: '名句诵读', quote: '先天下之忧而忧，后天下之乐而乐。', source: '——《岳阳楼记》', notes: '全班齐读两遍，注意节奏与重音。' },
        { kind: 'bullets', title: '文章脉络', items: ['叙事：滕子京谪守巴陵郡，重修岳阳楼', '写景：霪雨霏霏 / 春和景明，两种览物之情', '议论：不以物喜，不以己悲', '抒怀：先忧后乐，卒章显志'], notes: '请学生用四个字概括每一层。' },
        { kind: 'table', title: '炼字赏析', head: ['字词', '本义', '表达效果'], rows: [['衔', '用嘴含', '写洞庭湖含纳远山，气象宏阔'], ['吞', '吞咽', '写长江奔涌，气势磅礴'], ['浮光跃金', '浮动的光', '月下水波闪烁，动静相生'], ['静影沉璧', '静静的影', '月影如玉璧沉水，澄澈宁静']], notes: '分小组赏析，随后抢答。' },
        { kind: 'quote', title: '对比阅读', quote: '不以物喜，不以己悲。', source: '古仁人之心 · 与迁客骚人对照', notes: '讨论：这种态度在今天是否仍然适用？' },
        { kind: 'summary', title: '背诵支架', items: ['第一段：时间—人物—事件—缘由', '第二段：衔远山，吞长江 → 朝晖夕阴', '第三、四段：悲 / 喜 对举', '第五段：嗟夫 → 先忧后乐'], homework: '背诵全文；完成《导学》P41', notes: '用点名检查背诵。' },
      ],
    },
    'chinese-pdf': {
      title: '岳阳楼记 · 原文与注释', subject: '语文', animated: false,
      slides: [
        { kind: 'cover', kicker: '静态 PDF · 原文与注释', title: '岳阳楼记', sub: '范仲淹', meta: '语文备课组', notes: '供学生对照原文。' },
        { kind: 'quote', title: '原文（节选）', quote: '予观夫巴陵胜状，在洞庭一湖。衔远山，吞长江，浩浩汤汤，横无际涯。', source: '第二段', notes: '注意“汤汤”读 shāng。' },
        { kind: 'table', title: '重点注释', head: ['词', '释义'], rows: [['谪守', '因罪贬官到外地做州郡长官'], ['胜状', '胜景，美好景色'], ['朝晖夕阴', '早晨阳光明媚，傍晚天色阴暗'], ['南极潇湘', '南面直到潇水、湘水']], notes: '随文落实字词。' },
      ],
    },
    'english': {
      title: 'Unit 3 Reading: A Trip to the Countryside', subject: '英语', animated: true,
      slides: [
        { kind: 'cover', kicker: '牛津译林 · 8A · Unit 3', title: 'A Trip to the Countryside', sub: 'Reading · Period 1', meta: 'Teacher: Liu Xia', notes: 'Lead-in with two photos of the countryside.' },
        { kind: 'bullets', title: 'Learning objectives', items: ['Skim for the main idea of each paragraph', 'Scan for details about the farm activities', 'Use past simple to retell the trip', 'Talk about your own countryside experience'], notes: 'Ask two students to read the objectives aloud.' },
        { kind: 'table', title: 'While-reading: fill the chart', head: ['Time', 'Place', 'Activity'], rows: [['Saturday morning', 'the farm', 'picked strawberries'], ['Noon', 'a small restaurant', 'had a picnic'], ['Afternoon', 'the field', 'fed the sheep']], notes: 'Pair work, then quick answer.' },
        { kind: 'example', title: 'Language focus', stem: 'Rewrite: “We pick strawberries on the farm.” → past simple', steps: ['pick → picked', 'Add time marker: last Saturday'], answer: 'We picked strawberries on the farm last Saturday.', notes: 'Highlight regular verb -ed.' },
        { kind: 'summary', title: 'Retell the trip', items: ['First … then … after that … finally …', 'Use at least four past-tense verbs', 'Add one feeling sentence'], homework: 'Write 60 words about your own trip', notes: 'Photo answer for written work.' },
      ],
    },
    'physics': {
      title: '4.2 光的折射', subject: '物理', animated: true,
      slides: [
        { kind: 'cover', kicker: '人教版 · 八年级上册 · 第四章', title: '光的折射', sub: '4.2 · 实验探究', meta: '授课教师：王敏', notes: '用筷子“折断”的实验引入。' },
        { kind: 'bullets', title: '观察与猜想', items: ['插入水中的筷子看起来向上弯折', '池水看起来比实际浅', '光从一种介质斜射入另一种介质时传播方向改变'], notes: '让学生提出猜想并记录。' },
        { kind: 'refraction', title: '折射光路', notes: '强调折射光线、入射光线分居法线两侧。' },
        { kind: 'table', title: '实验数据', head: ['入射角', '折射角', '介质'], rows: [['30°', '22°', '空气 → 水'], ['45°', '32°', '空气 → 水'], ['60°', '41°', '空气 → 水'], ['30°', '19°', '空气 → 玻璃']], notes: '引导得出：折射角小于入射角。' },
        { kind: 'summary', title: '折射规律', items: ['三线共面，两线分居', '空气斜射入水或玻璃：折射角 < 入射角', '入射角增大，折射角随之增大', '垂直入射时传播方向不变'], homework: '课本 P84 动手动脑学物理 1–3', notes: '结束前生成课堂分析。' },
      ],
    },
  };

  /* ---------------- 快速作答题库 ---------------- */
  const quickQuestions = [
    { id: 'q1', type: 'choice', text: '一次函数 y = 2x + 1 的图象与 y 轴的交点坐标是', options: ['(0, 1)', '(1, 0)', '(0, −1)', '(−0.5, 0)'], answer: 0, knowledge: '一次函数图象' },
    { id: 'q2', type: 'choice', text: '若 y = kx + b 的图象经过第一、二、四象限，则', options: ['k>0, b>0', 'k>0, b<0', 'k<0, b>0', 'k<0, b<0'], answer: 2, knowledge: 'k、b 的符号' },
    { id: 'q3', type: 'judge', text: '把直线 y = −3x 向上平移 4 个单位得到 y = −3x + 4。', options: ['正确', '错误'], answer: 0, knowledge: '图象平移' },
  ];

  /* ---------------- P1：TUI ↔ 网页版功能对照表 ---------------- */
  const P = (g, cap, status, tui, api, evidence, note, steps) => ({ g, cap, status, tui, api, evidence, note, steps: steps || [] });
  const parity = [
    P('登录与会话', '密码 / 链接 / 业务会话登录', 'pass', '已实现', 'POST auth/login（封装）', 'web/login.tsx · tests/login.test.js', '三种方式均带二次确认，提示可能影响其他设备会话。', ['分别用三种方式登录并确认弹窗出现', '断网时给出可重试错误', '令牌只留在服务端']),
    P('登录与会话', '教师 APP 扫码登录与轮询', 'pass', '已实现', 'auth/scan · auth/scan-poll · auth/scan-cancel', 'web/login.tsx', '二维码到期刷新、切页取消、2 秒轮询；桌面端默认扫码。', ['过期后刷新', '切换登录方式时取消旧码', '扫码与选账号竞态只产生一个会话']),
    P('登录与会话', '本机保存账号（DPAPI）', 'pass', '桌面专有', 'auth/saved · auth/forget-saved', 'desktop/preferences.js', 'safeStorage 加密，落盘 0600，不保存密码；损坏时可扫码恢复。', ['重启后账号仍在', '移除账号后保险库同步', '关闭 safeStorage 时给出可读提示']),
    P('登录与会话', '多账号切换与隔离', 'pass', '已实现', 'auth/select · auth/remove', 'web/app.tsx', '课堂、下载、名册按账号 key 重建；失效账号禁选。', ['切换后旧课堂工具条消失', '旧课件缓存不可见', '过期账号提示重新登录']),
    P('登录与会话', '会话失效与结果未知锁', 'partial', '已实现', 'session · uncertain[]', 'web/app.tsx', '未知结果条已提示，但缺少逐条“已核对/标记失败”的操作入口。', ['GET 写入超时后写入被锁', '提供人工核对入口', '核对后解锁并回读']),
    P('登录与会话', '服务端注销与本地退出区分', 'pass', '已实现', 'auth/leave{remote}', 'web/app.tsx', '远程注销单独确认，避免误伤同账号其他设备。', ['本地退出不影响 APP', '远程注销有独立确认文案']),

    P('开课与课堂', '班级 / 学科来源（课堂专用接口）', 'pass', '已实现', 'classroom/classes · classroom/subjects', 'web/classroom-view.tsx ClassSubject', '按课务关系过滤，不用全校班级列表。', ['切班后学科列表随之刷新', '无课务班级不出现']),
    P('开课与课堂', '开课与幂等', 'partial', '已实现', 'classroom/start', 'web/app.tsx accept()', '自动开课已优先恢复已有课堂；多窗口/超时重复创建的防护仍需补测。', ['多标签同时登录只创建一堂课', '超时重试不重复创建', '重启后恢复同一 lesson_id']),
    P('开课与课堂', '每账号默认班级学科与自动开课', 'pass', '桌面专有', 'auth/preferences', 'desktop/preferences.js · web/desktop-ui.tsx', 'autoStart 需同时具备 classId 与 subjectId。', ['保存后重启生效', '缺一项时禁用保存']),
    P('开课与课堂', '课堂回看与日期切换', 'partial', '已实现', 'classroom/date', 'docs/课堂实时互动实现计划.md', '回看模式禁写已实现；网页版日期切换控件尚未接入。', ['回看模式所有写入按钮禁用', '切日期失败恢复原工作台']),
    P('开课与课堂', '下课与课堂分析', 'pass', '已实现', 'classroom/end · classroom/analysis', 'tests/lesson-analysis.test.js', '分析空状态与 error 50 已覆盖。', ['下课前禁止有进行中互动', '分析生成有二次确认与回读']),

    P('讲义与资源', '课堂讲义列表与排序', 'partial', '已实现', 'classroom handouts + teaching list', 'web/classroom.js lessonState()', '课堂列表未证实一定带 update_time；需按稳定 object_id 跨接口补时间，未知排末尾。', ['缺时间的讲义由教学列表补齐', '两边都缺时排末尾并标注', '不得用标题猜测时间']),
    P('讲义与资源', '原文件地址与预览地址解析', 'pass', '已实现', 'ow365 furl → file.5gzhike.com', 'web/classroom.js courseware()', '只接受 https://file.5gzhike.com 且无 userinfo 的原址。', ['非白名单域名降级为仅预览', 'furl 解析失败不报错崩溃']),
    P('讲义与资源', '下发讲义 / 结束下发', 'pass', '已实现', 'classroom/send · classroom/send-end', 'web/classroom-view.tsx', '与“下载打开”是独立动作，各自确认。', ['下发不触发下载', '重复下发同一讲义被禁用', '结束下发后学生端回到默认']),
    P('讲义与资源', '课件下载（进度/取消/重试）', 'partial', '桌面专有', 'courseware:download IPC', 'desktop/courseware.js', '无总大小走不定进度；400MB 上限、签名校验、.part 清理已实现；手动重试入口缺失。', ['无 content-length 时显示不定进度', '取消后残留目录清理', '失败后可手动重试', '重复点击不产生第二个任务']),
    P('讲义与资源', '讲义编辑 / 发送 / 分享 / 移动 / 打印', 'todo', '已实现', 'teaching/make/handouts/info 等', 'docs/教学与资源接口.md', '网页版仅有查询入口，编辑与分享流程未落地。', ['编排素材与习题', '选择教师分享', '移动到教材章节', '打印预览']),
    P('讲义与资源', '资源广场检索与预览', 'partial', '已实现', 'rs/get_resource · rs/get_question', 'tests/resource-plaza.test.js', 'POST 用于查询，不能按方法开放写入；收藏/下载需单独验证。', ['按学段教材章节筛选', '题目预览含答案解析', '收藏写入单独确认']),
    P('讲义与资源', '画板批注只读预览', 'partial', '已实现', 'classroom/draw', 'web/classroom-view.tsx Draw', '教师批注按页统计已实现，学生个人笔迹未解析。', ['翻页显示对应页批注', '无批注时空状态']),
    P('讲义与资源', 'WPS 网页预览与令牌续期', 'partial', '已实现', '预览令牌接口', 'docs/教学与资源接口.md', '到期前 5 分钟续期已实现；网页版新窗口回退与失败重取尚缺。', ['令牌过期自动续期', '续期失败提示重新获取', '弹窗被拦截时新窗口回退']),

    P('班级与德育', '班级 / 学生 / 小组管理', 'todo', '已实现', 'class_manage 相关接口', 'tests/roster.test.js', '网页版只有名册查询，增删改与分组未实现。', ['新建虚拟班级', '导入学生', '分组与标签', '删除有二次确认与回读']),
    P('班级与德育', '学生与小组评分', 'pass', '已实现', 'score 域', 'tests/moral.test.js', '学生与小组独立累计，不互相折算。', ['批量加减分', '评分明细可追溯', '导出 Excel']),
    P('班级与德育', '德育考评配置与写入', 'todo', '已实现', 'moral_education 域', 'docs/教师端功能地图.md', '模板、父子指标、启停状态在网页版尚无页面。', ['新建模板与指标', '新建考评并评分', '导出班级合计与名次']),
    P('班级与德育', '综合评价与导出', 'partial', '已实现', 'comprehensive_evaluation 域', 'docs/教师端功能地图.md', '统计页可用，Excel 导出链路未验证。', ['跨场景累计加扣分', '导出文件可打开']),

    P('作业与考试', '作业创建 / 发布 / 催交', 'todo', '已实现', 'teaching/create/update/task/info', 'tests/task-exam.test.js', '网页版仅列表查询。', ['选接收对象', '发布时间与内容', '催交有独立确认']),
    P('作业与考试', '作业批改与结果', 'partial', '已实现', 'teaching/task/correction', 'tests/task-exam.test.js', '批改列表可查，逐题批改与提交未接入。', ['逐题批改保存', '结果正确率与知识点', '导出']),
    P('作业与考试', '纸质作业编排与 PDF', 'todo', '已实现', 'task/paper_make', 'answer-sheet.js', '题号规则、作答区、PDF 生成在网页版缺失。', ['题组编排', '生成 PDF 并下载', '答题卡与题号一致']),
    P('作业与考试', '考试组卷与发布', 'todo', '已实现', 'teaching/create/update/exam/info', 'tests/task-exam.test.js', '分值、时间、答案开放、主观题批改方式未落地。', ['组卷设分', '发布对象', '答案开放时间']),
    P('作业与考试', '新版考务 / 收录 / 阅卷分配', 'partial', '已实现', 'current-exam 域', 'tests/current-exam.test.js · exam-intake-store.js', '收录存储已实现，阅卷分配 UI 未补齐。', ['收录试卷', '分配阅卷教师', '进度与冲突提示']),
    P('作业与考试', 'AI 试卷批改', 'todo', '已实现', 'correction/ai/*', 'api-catalog.json CORRECTION_AI_*', '标准匹配、批量提交、结果保存在网页版缺失。', ['匹配批改标准', '批量提交', '保存结果并回读']),

    P('扫描与录播', '答题卡文件导入', 'todo', '已实现', 'answer-sheet 解析', 'answer-sheet.js · tests/exam-scanner.test.js', '网页版没有导入入口。', ['导入图片/PDF', '识别学生关联', '异常数据可修正']),
    P('扫描与录播', '教师本机扫描仪连接组件', 'todo', '部分实现', 'exam-scanner 桥接', 'exam-scanner.js', '学校内网部署时需能操作教师本机扫描仪，当前无独立连接组件。', ['内网 HTTPS 下连接本机组件', '断连重试', '权限拒绝时可读提示']),
    P('扫描与录播', '课堂录播上传 / 暂停 / 断点', 'partial', '已实现', 'recorded-upload', 'recorded-upload.js · tests/recorded-upload.test.js', '上传与断点已实现，网页版暂停/恢复 UI 未接。', ['大文件分片', '暂停后恢复', '断网续传']),
    P('扫描与录播', '录播列表与转码状态', 'partial', '已实现', 'recorded 域', 'tests/recorded.test.js', '列表可查，转码状态轮询与评课附件未接。', ['转码中状态刷新', '播放与附件下载']),

    P('学情与推送', '班级 / 学生 / 小组学情', 'partial', '已实现', 'study/new/*', 'tests/study-analysis.test.js', '趋势与知识点图谱部分可用，小组视图缺。', ['按日周月切换', '特别关注名单写入', '图谱可展开']),
    P('学情与推送', '历年学情与错题', 'partial', '已实现', 'study/history/*', 'tests/study-history.test.js · study-wrong.test.js', '错题重扫未接入网页版。', ['学年学期切换', '错题重扫', '跨班授权边界']),
    P('学情与推送', '学情导出', 'todo', '已实现', 'study-history-export', 'study-history-export.js', '导出接口调用未确认，需先核实依据。', ['导出 Excel', '字段与页面一致', '大数据量分页导出']),
    P('学情与推送', '智能推送创建与批改', 'partial', '已实现', 'teaching/push · v2/push/*', 'tests/smart-push.test.js', '记录可查，创建与批改未接入。', ['按知识点选题', '生成推送', '批改并保存']),

    P('AI 与通知', 'AI 助手 SSE 对话', 'partial', '部分实现', 'ai-stream', 'ai-stream.js · tests/ai-stream.test.js', 'SSE 已实现；教材上下文与教案模板未接。', ['流式增量渲染', '中断可恢复', '错误帧可读']),
    P('AI 与通知', 'AI 附件 / 教材 / 教案 / 报告', 'todo', '部分实现', 'assistant 域', 'web/assistant-view.tsx', '附件上传、教材上下文、教案生成与报告导出未落地。', ['上传附件', '选择教材上下文', '生成教案并导出']),
    P('AI 与通知', '吉仔助手开关与学生对话', 'pass', '已实现', 'ai_begin · ai_end · get_stu_msg', 'docs/课堂实时互动实现计划.md', '权限 id=11 门控，助手关闭时不读学生对话。', ['未授权时入口隐藏', '开关有确认与回读']),
    P('AI 与通知', '教学工具目录（教具）', 'pass', '已实现', 'get_kt_tool', 'docs/课堂实时互动实现计划.md', '权限 id=10 门控；H5 教具只给真实链接，不伪造画面。', ['未授权隐藏', '链接在新窗口打开']),
    P('AI 与通知', '站内通知与批改跳转', 'partial', '已实现', 'notice 域', 'tests/notice.test.js', '通知列表可查，标记已读与跳转 correct_list 未接。', ['未读徽标', '标记已读为写入需确认', '跳转到对应批改列表']),

    P('课中互动', '点名 / 抢答', 'pass', '已实现', 'classroom/tool-start · tool-poll · tool-end', 'tests/classroom-live.test.js', '同一时刻只允许一个进行中互动。', ['发起有确认', '超时 120s 提示结束', '结束后可评分']),
    P('课中互动', '快速作答与学生明细', 'partial', '已实现', 'quick/response 轮询', 'web/classroom-view.tsx', '明细已能列出学生，但选项统计与逐生正误判定尚未完成。', ['选项分布实时刷新', '逐生答案与用时', '明细内直接加分']),
    P('课中互动', '拍照作答与批改', 'partial', '已实现', 'screenshot · correction', 'tests/classroom-live.test.js', '上传链路已通；批改类型切换与状态查询 UI 未补齐。', ['本地 PNG 上传', '3 秒轮询 + 新提交补轮询', '开始/结束批改与状态查询']),
    P('课中互动', '课中加减分', 'pass', '已实现', 'classroom/score', 'web/presentation-toolbar.tsx', '失败保留选择，避免重复提交。', ['多选学生', '失败后选择保留', '回读分数一致']),
    P('课中互动', '课中排名', 'pass', '已实现', 'classroom/rank（rank_type=3）', 'tests/classroom-live.test.js', '本地升降序、并列按姓名排序，服务端响应不改。', ['切序稳定', '空排名提示']),
    P('课中互动', '浮条跟随实际放映屏幕', 'partial', '桌面专有', 'watch-slideshow.ps1', 'desktop/main.js toolbar()', '已按最近显示器定位；双屏演讲者视图、不同 DPI 与焦点行为未验收。', ['放映在副屏时浮条在副屏', '退出放映即隐藏', '编辑窗口不弹浮条']),
    P('课中互动', '浮条默认高度与按需展开', 'todo', '桌面专有', 'classroom:collapse IPC', 'desktop/main.js', '当前展开高度最大 525px，遮挡过多；需缩小默认高度并让详情按需展开。', ['默认高度 ≤ 130 DIP', '详情面板按需展开', '收起后仍可键盘翻页']),

    P('桌面与部署', '应用内 PDF / PPT 放映', 'partial', '桌面专有', 'internalPdf + PDF.js', 'desktop/office.js · web/desktop-ui.tsx', 'PDF 直接渲染；PPT 依赖 LibreOffice，安装门槛需降低并说明动画/媒体限制。', ['缺转换器时明确提示', '转换失败可回退 Office', '断网可放映已下载课件']),
    P('桌面与部署', 'PowerPoint / WPS 显式启动', 'partial', '桌面专有', 'App Paths 注册表探测', 'desktop/office.js openNative()', '未安装时给出可切换提示；真实 Office 未验收。', ['未安装提示切换', '系统默认关联失败可回退']),
    P('桌面与部署', 'Windows 打包与可复现构建', 'todo', '桌面专有', 'npm --prefix desktop run pack:win', 'desktop/pack.js', 'Electron/Packager 下载受网络阻塞，桌面依赖无锁文件，无可用发布包。', ['锁定桌面依赖', '打包后校验 ps1/worker/asar 路径', '产出可复现发布说明']),
    P('桌面与部署', '学校 HTTPS 内网部署文档', 'todo', '缺文档', '—', 'web/server.js', '需说明证书、反代、Cookie 与本机扫描组件的连通方式。', ['HTTPS 部署步骤', '多教师会话隔离', '文件隔离与清理']),
    P('桌面与部署', '令牌留服务端 / 写入不自动重放', 'pass', '已实现', 'client.request confirmed', 'web/client.ts · web/server.js', '写入超时不自动重放；GET 写入进入结果未知锁。', ['超时不重放', '未知锁阻断后续写入', '人工核对后解锁']),
    P('桌面与部署', '脱敏夹具与回归', 'partial', '已实现', 'node --test tests/*.test.js', 'tests/demo-store.js', 'TUI 回归可跑；网页版多标签重复提交、扫描、录播夹具待补。', ['多标签重复提交', '大文件下载', 'AI SSE 中断', '扫描与录播']),
    P('桌面与部署', '真实课堂验收', 'noapi', '待授权', '—', 'docs/Windows 大屏客户端接手提示词.md', '需授权测试账号与测试班，且不得影响真实学生数据。', ['获得书面授权', '只用测试班', '记录可回溯的验收报告']),
  ];

  /* ---------------- P0：构建与发布 ---------------- */
  const buildSteps = [
    { id: 'root', name: '安装根目录依赖并锁定', cmd: 'npm ci', note: '根目录已有 package-lock.json；web:build 依赖 tsc 与 esbuild。', kind: 'sim' },
    { id: 'desktop', name: '安装桌面依赖并生成锁文件', cmd: 'npm --prefix desktop install --package-lock-only && npm --prefix desktop ci', note: 'Electron / @electron/packager 首次下载易受网络阻塞，建议配置镜像或离线缓存。', kind: 'sim' },
    { id: 'web', name: '构建网页产物与 PDF.js worker', cmd: 'npm run web:build', note: 'tsc -p web/tsconfig.json 后由 web/build.js 打包，并复制 pdf.worker.mjs。', kind: 'sim' },
    { id: 'start', name: '开发模式启动客户端', cmd: 'npm --prefix desktop start', note: '主进程会拉起本地 127.0.0.1 服务并加载 ?desktop=1。', kind: 'hw' },
    { id: 'pack', name: '打包 Windows 发布目录', cmd: 'npm --prefix desktop run pack:win', note: '校验 watch-slideshow.ps1 落在 app.asar.unpacked，PDF worker 与模块依赖齐全。', kind: 'sim' },
    { id: 'smoke', name: '发布包冒烟：登录→开课→下载→放映', cmd: 'dist\\fiveg-classroom-win32-x64\\fiveg-classroom.exe', note: '必须在真实 Windows + Office + 双屏环境执行。', kind: 'hw' },
  ];
  const blockers = [
    { title: 'Electron / Packager 下载网络错误', body: '桌面依赖尚无锁文件，二进制下载失败会中断安装。可设置 <code>ELECTRON_MIRROR</code> 与 <code>electron_config_cache</code>，或先在有网机器上生成 <code>desktop/package-lock.json</code> 后离线安装。' },
    { title: '没有可用 Windows 发布包', body: '当前仓库只有开发快照。打包产物、PowerShell 脚本路径与启动路径必须在 Windows 上验证，不能以 Linux 模拟结果替代。' },
    { title: '真实硬件与账号未验收', body: '真实账号、Office 双屏放映、扫描仪与内网 HTTPS 部署均属真实验收，需授权后单独执行并留痕。' },
  ];
  const releaseChecks = [
    { id: 'lock', text: 'desktop/package-lock.json 已提交且可 npm ci 复现', kind: 'sim' },
    { id: 'ps1', text: 'watch-slideshow.ps1 位于 app.asar.unpacked 并可被 spawn', kind: 'sim' },
    { id: 'worker', text: 'pdf.worker.mjs 随包发布且路径可加载', kind: 'sim' },
    { id: 'deps', text: '打包后 node_modules 依赖齐全（ali-oss/exceljs/jszip/ws 等）', kind: 'sim' },
    { id: 'path', text: '发布包在纯英文与含空格路径下均可启动', kind: 'hw' },
    { id: 'dpapi', text: 'DPAPI 保险库落盘 0600，重启后账号可恢复', kind: 'hw' },
    { id: 'office', text: 'PowerPoint / WPS / 系统默认三种打开通路实测', kind: 'hw' },
    { id: 'dual', text: '双屏演讲者视图 + 125%/150% 缩放浮条定位实测', kind: 'hw' },
    { id: 'scan', text: '教师本机扫描仪组件在学校内网 HTTPS 下可用', kind: 'hw' },
    { id: 'auth', text: '真实写入仅使用授权测试账号与测试班', kind: 'hw' },
  ];

  /* ---------------- 验收清单（控制台） ---------------- */
  const acceptance = [
    { id: 'login-two', text: '登录页左右两栏：左本机账号、右默认扫码', kind: 'sim' },
    { id: 'scan-race', text: '扫码刷新/取消/切换与选账号竞态', kind: 'sim' },
    { id: 'dpapi', text: '凭据 DPAPI 加密、不保存密码', kind: 'sim' },
    { id: 'auto', text: '登录直入开课页，自动开课优先恢复', kind: 'sim' },
    { id: 'idempotent', text: '多窗口/重启/超时不重复创建课堂', kind: 'sim' },
    { id: 'sort', text: '讲义按更新时间倒序，未知排末尾', kind: 'sim' },
    { id: 'furl', text: 'ow365 furl 原址与预览地址核对', kind: 'sim' },
    { id: 'send', text: '下发与下载是独立动作', kind: 'sim' },
    { id: 'dl', text: '下载进度/无总大小/取消/重试/去重', kind: 'sim' },
    { id: 'clean', text: '切换账号清理残留与旧数据', kind: 'sim' },
    { id: 'verify', text: '完整校验后自动打开', kind: 'sim' },
    { id: 'nobar', text: '编辑窗口不弹浮条', kind: 'sim' },
    { id: 'bar', text: '浮条在实际放映屏幕底部，退出即隐藏', kind: 'sim' },
    { id: 'collapse', text: '收起后仍可键盘翻页', kind: 'sim' },
    { id: 'internal', text: 'PDF/PPT 应用内放映与缺转换器提示', kind: 'sim' },
    { id: 'offline', text: '断网可放映已下载课件', kind: 'sim' },
    { id: 'tools', text: '首屏五项互动 + 更多六项均可完成', kind: 'sim' },
    { id: 'unknown', text: 'GET 写入超时进入未知锁并人工核对', kind: 'sim' },
    { id: 'dpi', text: '1080p/4K 与 125%/150% 大字号对比度', kind: 'hw' },
    { id: 'realoffice', text: '真实 Office 双屏演讲者视图', kind: 'hw' },
    { id: 'realscan', text: '真实扫描仪与内网 HTTPS', kind: 'hw' },
    { id: 'realclass', text: '授权测试账号真实课堂验收', kind: 'hw' },
  ];

  const tools = [
    { name: '课堂计时器', url: 'https://tool.5gzhike.com/timer', local: 'timer' },
    { name: '随机分组', url: 'https://tool.5gzhike.com/group', local: 'group' },
    { name: '幸运骰子', url: 'https://tool.5gzhike.com/dice', local: 'dice' },
    { name: '课堂计分板', url: 'https://tool.5gzhike.com/scoreboard', local: null },
    { name: '几何画板', url: 'https://tool.5gzhike.com/geometry', local: null },
  ];

  return { accounts, classes, subjects, classSubjects, classroomHandouts, teachingHandouts, materials, questions, makeRoster, decks, quickQuestions, parity, buildSteps, blockers, releaseChecks, acceptance, tools, NAMES };
})();