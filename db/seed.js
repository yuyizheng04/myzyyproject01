const { db, initSchema } = require('./database');

const subjects = [
  {
    id: 'it',
    name: '信息技术',
    subtitle: 'Python 编程 · 数据结构 · 算法原理',
    description: '紧扣浙江高中信息技术新课标（必修1《数据与计算》、选择性必修1《数据与数据结构》），用可交互 SVG 动画可视化代码执行、内存引用与经典数据结构算法。',
    theme_color: '#2563eb'
  },
  {
    id: 'gt',
    name: '通用技术',
    subtitle: '金工工艺 · 木工榫卯 · 电子控制电路',
    description: '紧扣浙江高中通用技术新课标（《技术与设计1/2》、选择性必修1《电子控制技术》），用代码绘制的工程级 SVG 动画拆解工艺操作、结构受力与模拟/数字电路原理。',
    theme_color: '#d97706'
  }
];

const categories = [
  { id: 'it-python', subject_id: 'it', name: 'Python 语法与核心机制', code: '必修1 · 数据与计算', sort_order: 1 },
  { id: 'it-ds', subject_id: 'it', name: '数据结构与经典算法', code: '选择性必修1 · 数据结构', sort_order: 2 },
  { id: 'gt-metal', subject_id: 'gt', name: '金工加工工艺', code: '技术与设计1 · 金工', sort_order: 1 },
  { id: 'gt-wood', subject_id: 'gt', name: '木工榫卯与结构力学', code: '技术与设计1/2 · 结构', sort_order: 2 },
  { id: 'gt-circuit', subject_id: 'gt', name: '电子控制与电路原理', code: '选择性必修1 · 电控', sort_order: 3 }
];

const lessons = [
  // ================= 信息技术：Python 语法 =================
  {
    id: 'it-py-slice',
    subject_id: 'it',
    category_id: 'it-python',
    title: '序列索引、切片与内存引用',
    subtitle: '正负双向索引、s[start:end:step] 步长提取与可变/不可变对象',
    exam_weight: '高频选考',
    difficulty: 1,
    animation_type: 'py_slice',
    summary: 'Python 字符串与列表均支持从左往右（0 到 n-1）和从右往左（-1 到 -n）两套索引体系。切片操作遵循“左闭右开”原则，步长为负时按逆序提取；列表属于可变对象，赋值传递引用，切片则创建浅拷贝。',
    key_points: [
      { title: '左闭右开原则', content: '表达式 s[start:end:step] 包含索引 start，不包含索引 end。省略 start 默认从边界开始，省略 end 默认到另一端边界。', tip: '选考常考负步长 s[::-1] 实现反转，以及 s[5:1:-2] 这类逆向切片！' },
      { title: '正负索引换算', content: '长度为 n 的序列中，负索引 -k 等价于正索引 n - k，例如最后一个元素为 s[-1] == s[n-1]。', tip: '切片越界不会报错，而单个索引访问越界会抛出 IndexError。' },
      { title: '引用赋值 vs 切片拷贝', content: 'b = a 让 b 与 a 指向同一块列表内存，修改 b[0] 会同步影响 a[0]；而 b = a[:] 会创建新列表对象。', tip: '二维列表初始化 [[0]*3]*2 会产生行引用共享陷阱！' }
    ],
    code_snippet: `s = "ZJTECH2026"
print(s[0:6:2])    # "ZTC" (步长为2，左闭右开)
print(s[-4:])      # "2026" (负索引切片)
print(s[::-1])     # "6202HCETJZ" (负步长逆序)

a = [10, 20, 30]
b = a              # 引用赋值：指向同一列表
c = a[:]           # 切片复制：独立新列表
b[0] = 99          # a[0] 同步变为 99，c[0] 仍为 10`,
    exam_tips: [
      '当步长 step < 0 时，若 start <= end（换算为正索引后），切片结果为空序列 "" 或 []。',
      '字符串是不可变对象，不能执行 s[0] = "A"，必须通过切片拼接重新生成。',
      '浙江选考选择题中经常结合 len(s) 与切片考察字符串加密/移位后的输出结果。'
    ],
    sort_order: 1
  },
  {
    id: 'it-py-flow',
    subject_id: 'it',
    category_id: 'it-python',
    title: '条件分支与循环执行流程',
    subtitle: 'if-elif-else 互斥分支、for/while 循环追踪与 break/continue 控制',
    exam_weight: '核心必考',
    difficulty: 2,
    animation_type: 'py_flow',
    summary: '程序控制结构是阅读与补全浙江选考 Python 代码的基石。通过流程图与变量追踪表同步观察每次循环迭代中条件判断、累加器更新及循环终止边界，可快速破解阅读理解题。',
    key_points: [
      { title: 'if-elif-else 互斥性', content: '一旦某个条件分支成立并执行完毕，后续所有 elif 和 else 分支将被直接跳过，不会再判断。', tip: '注意多个独立 if 语句与 if-elif 链的区别！' },
      { title: 'for 与 range(a, b, c)', content: 'range(start, stop, step) 同样左闭右开；循环变量遍历完最后一个有效值后结束。', tip: 'while 循环结束后，控制变量通常停留在“刚刚不满足条件”的值。' },
      { title: 'break 与 continue', content: 'break 立即跳出当前所在的一层循环；continue 仅跳过本次循环剩余语句，直接进入下一次条件判断。', tip: '在嵌套循环中，break 只能跳出内层循环，不影响外层循环。' }
    ],
    code_snippet: `# 浙江选考经典：统计区间内奇数和，遇条件提前终止
total = 0
for i in range(1, 10):
    if i % 2 == 0:
        continue       # 跳过偶数
    total += i
    if total > 15:
        break          # 累加超 15 立即终止循环
print("total =", total, "last i =", i)`,
    exam_tips: [
      '做代码追踪题务必在草稿纸画出变量状态表（如 i, total, flag 的每步变化）。',
      'while 条件中使用 and / or 时要注意短路求值：左侧已确定结果时右侧不会执行（可防索引越界）。',
      '注意缩进决定语句归属，else 总是与同一缩进层级的 if（或 for/while）配对。'
    ],
    sort_order: 2
  },
  {
    id: 'it-py-recursion',
    subject_id: 'it',
    category_id: 'it-python',
    title: '函数调用栈与递归原理',
    subtitle: '栈帧压栈（递推）与回溯（回归）、递归出口与调用树展开',
    exam_weight: '选考压轴',
    difficulty: 3,
    animation_type: 'py_recursion',
    summary: '函数调用自身称为递归。每次调用都会在内存中压入一个新的栈帧（保存形参、局部变量和返回地址），直到触发基准条件（递归出口）后逐层弹栈返回结果。',
    key_points: [
      { title: '递归两要素', content: '① 递归边界（出口条件，不再调用自身）；② 递归体（将原问题拆解为规模更小的同类子问题）。', tip: '缺少出口或规模未向出口收敛会导致 RecursionError（栈溢出）。' },
      { title: '递推与回归两阶段', content: '递归调用前的语句按“压栈顺序”执行，递归调用后的语句按“弹栈逆序”执行。', tip: '选考常考：在递归调用之后 print(n) 会导致结果逆序输出！' },
      { title: '递归树与重复计算', content: '如斐波那契数列 fib(n) = fib(n-1) + fib(n-2) 会展开成二叉树状调用，存在大量重复子问题。', tip: '理解调用总次数规律：f(n) 的调用树节点数呈指数增长。' }
    ],
    code_snippet: `def fact(n):
    if n <= 1:          # 递归出口（基准条件）
        return 1
    sub = fact(n - 1)   # 递推阶段：压入新栈帧
    return n * sub      # 回归阶段：弹栈计算返回

print(fact(4))          # 4 * (3 * (2 * 1)) = 24`,
    exam_tips: [
      '遇到递归输出题，先画调用栈或调用树，明确区分“调用前操作”和“返回后操作”。',
      '浙江选考常将递归与进制转换（十进制转二进制）、字符串反转、二分查找结合命题。',
      'Python 默认最大递归深度约为 1000 层。'
    ],
    sort_order: 3
  },

  // ================= 信息技术：数据结构与算法 =================
  {
    id: 'it-ds-linkedlist',
    subject_id: 'it',
    category_id: 'it-ds',
    title: '数组与链表（二维列表模拟链表）',
    subtitle: '连续存储 vs 链式存储、节点插入删除指针重定向及浙江选考 data/next 模拟',
    exam_weight: '选考压轴',
    difficulty: 3,
    animation_type: 'ds_linkedlist',
    summary: '数组在内存中连续存放，支持 O(1) 随机访问但插入删除需移动大量元素；链表通过指针域串联离散节点，插入删除仅需修改 O(1) 次指针。浙江选考常用二维列表 data = [[val, next], ...] 来模拟单向链表！',
    key_points: [
      { title: '节点插入黄金顺序', content: '在节点 p 之后插入新节点 q：必须先执行 q.next = p.next，再执行 p.next = q，否则会丢失后继链表！', tip: '口诀：“先连后，再断前”，顺序颠倒就会断链！' },
      { title: '节点删除操作', content: '删除节点 p 的后继节点：执行 p.next = p.next.next（在二维列表模拟中即 data[p][1] = data[data[p][1]][1]）。', tip: '删除头节点时需特殊更新 head = data[head][1]。' },
      { title: '二维列表模拟链表', content: 'data[p][0] 表示节点 p 的数据域，data[p][1] 表示节点 p 的指针域（指向下一个节点在列表中的下标，-1 表示链表尾）。', tip: '这是浙江信息技术选考压轴大题的最高频考法！' }
    ],
    code_snippet: `# 浙江选考标准：二维列表模拟单向链表 [值, 后继下标]
data = [['A', 2], ['C', 3], ['B', 1], ['D', -1]]
head = 0  # 逻辑顺序: A(0) -> B(2) -> C(1) -> D(3) -> -1

# 在节点 p=2 ('B') 后插入新节点 'X' (下标 4)
data.append(['X', -1])
q = 4
data[q][1] = data[2][1]  # Step 1: X.next = B.next (指向 1)
data[2][1] = q           # Step 2: B.next = 4 (指向 X)`,
    exam_tips: [
      '链表不支持随机访问，查找第 k 个元素必须从 head 出发依次沿指针域遍历，时间复杂度 O(n)。',
      '审题时务必分清“物理存储下标（列表索引）”与“逻辑顺序（沿 next 指针走出的序列）”。',
      '带头节点的链表可以统一头插和中间插入的代码逻辑，避免单独修改 head。'
    ],
    sort_order: 4
  },
  {
    id: 'it-ds-stack-queue',
    subject_id: 'it',
    category_id: 'it-ds',
    title: '栈（LIFO）与循环队列（FIFO）',
    subtitle: '后进先出栈顶指针操作、先进先出循环队列取模运算及出栈序列判断',
    exam_weight: '高频选考',
    difficulty: 2,
    animation_type: 'ds_stack_queue',
    summary: '栈是仅在栈顶（top）进行插入和删除的受限线性表，遵循“后进先出（LIFO）”；队列在队尾（tail）入队、队首（head）出队，遵循“先进先出（FIFO）”。使用数组模拟循环队列可有效消除“假溢出”。',
    key_points: [
      { title: '栈的数组模拟', content: '初始 top = -1。入栈：top += 1; st[top] = x；出栈：x = st[top]; top -= 1；栈空条件：top == -1。', tip: '经典应用：括号匹配、表达式求值、进制转换、撤销操作。' },
      { title: '队列的数组模拟', content: '初始 head = 0, tail = 0。入队：q[tail] = x; tail += 1；出队：x = q[head]; head += 1；队空：head == tail，元素个数为 tail - head。', tip: '注意教材中 tail 指向“下一个可入队的空位置”，而非最后一个元素！' },
      { title: '循环队列取模公式', content: '容量为 n 的循环队列（预留一个空位区分空/满）：入队 tail = (tail + 1) % n；队满条件 (tail + 1) % n == head；长度 (tail - head + n) % n。', tip: '入栈序列为 1,2,3 时，唯一不可能的出栈序列是 3,1,2！' }
    ],
    code_snippet: `# 栈（LIFO）数组模拟
st = [0] * 6; top = -1
top += 1; st[top] = 'A'     # 入栈 Push
val = st[top]; top -= 1     # 出栈 Pop

# 循环队列（FIFO）数组模拟（容量 n=6，最多存 5 个）
n = 6; q = [''] * n; head = tail = 0
if (tail + 1) % n != head:  # 判满
    q[tail] = 'J1'
    tail = (tail + 1) % n`,
    exam_tips: [
      '判断合法出栈序列口诀：对任意已出栈元素 x，在它之后出栈且入栈序号小于 x 的元素，必须按“严格降序”排列！',
      '注意题目中栈顶指针 top 的初值是 -1（指向栈顶元素）还是 0（指向下一个空位）。',
      '队列常与广度优先模拟、任务调度、排队叫号系统结合出综合填空题。'
    ],
    sort_order: 5
  },
  {
    id: 'it-ds-btree',
    subject_id: 'it',
    category_id: 'it-ds',
    title: '二叉树结构与四种遍历',
    subtitle: '前/中/后/层序遍历动画、二叉树性质与完全二叉树数组下标映射',
    exam_weight: '高频选考',
    difficulty: 2,
    animation_type: 'ds_btree',
    summary: '二叉树每个节点最多有两个子节点（左子树与右子树，左右有严格顺序）。掌握前序（根左右）、中序（左根右）、后序（左右根）及层序遍历，以及完全二叉树的数组索引关系是浙江选考必得分点。',
    key_points: [
      { title: '三大深度优先遍历', content: '前序：根→左→右；中序：左→根→右；后序：左→右→根。三者中“根”出现的位置决定了遍历名称。', tip: '已知【前序+中序】或【后序+中序】可唯一还原二叉树；仅知【前序+后序】不能唯一确定！' },
      { title: '二叉树核心性质', content: '① 第 k 层最多 2^(k-1) 个节点；② 高度为 h 最多 2^h - 1 个节点；③ 叶子节点数 n0 = 度为2节点数 n2 + 1。', tip: '公式 n0 = n2 + 1 几乎每年必考！' },
      { title: '数组存储下标公式', content: '若根节点下标为 0，则节点 i 的左孩子为 2i + 1，右孩子为 2i + 2，父节点为 (i - 1) // 2。', tip: '若题目规定根节点下标从 1 开始，则左右孩子为 2i 和 2i + 1，父节点为 i // 2。' }
    ],
    code_snippet: `# 完全二叉树数组表示（根节点下标 0）
tree = ['A', 'B', 'C', 'D', 'E', 'F', 'G']

def preorder(i):
    if i >= len(tree) or tree[i] is None:
        return
    print(tree[i], end=' ')   # 访问根
    preorder(2 * i + 1)       # 遍历左子树
    preorder(2 * i + 2)       # 遍历右子树`,
    exam_tips: [
      '前序遍历的第一个元素必为整棵树的根；后序遍历的最后一个元素必为整棵树的根。',
      '在完全二叉树中，若总节点数为 n，则最后一个非叶子节点编号（从1起）为 n // 2，度为1的节点最多只有 1 个（n为偶数时有1个，奇数时0个）。',
      '利用中序遍历定位根节点，可将左右子树节点集合一分为二，递归还原树形结构。'
    ],
    sort_order: 6
  },
  {
    id: 'it-ds-sorting',
    subject_id: 'it',
    category_id: 'it-ds',
    title: '冒泡排序与选择排序原理',
    subtitle: '相邻比较交换、每趟确定最值、加工趟数与比较/交换次数分析',
    exam_weight: '核心必考',
    difficulty: 2,
    animation_type: 'ds_sorting',
    summary: '冒泡排序通过相邻元素两两比较交换，使每趟最值“浮”到有序区端点；选择排序每趟从未排序区扫描记录最值下标 k，扫描结束后仅做一次交换。两者平均时间复杂度均为 O(n²)。',
    key_points: [
      { title: '冒泡排序特征', content: 'n 个元素最多进行 n-1 趟排序；第 i 趟（从1起）比较 n-i 次。若某趟未发生交换可提前结束。冒泡排序是稳定排序。', tip: '审题注意内层循环是从后往前冒（最小值沉头），还是从前往后冒（最大值沉尾）！' },
      { title: '选择排序特征', content: '第 i 趟假设 k = i 为最值下标，遍历 i+1..n-1 更新 k，内循环结束后若 k != i 才交换 a[i] 与 a[k]。', tip: '选择排序每趟最多交换 1 次，数据移动次数远少于冒泡排序，但属于不稳定排序。' },
      { title: '时间复杂度与比较次数', content: 'n 个数据的冒泡/选择排序总比较次数均为 n(n-1)/2，时间复杂度 O(n²)。', tip: '选考常给出 1~2 趟排序后的中间序列，要求反推所用算法或第 k 趟结果。' }
    ],
    code_snippet: `# 冒泡排序（升序，大数向后冒）
n = len(a)
for i in range(n - 1):
    for j in range(0, n - 1 - i):
        if a[j] > a[j + 1]:
            a[j], a[j + 1] = a[j + 1], a[j]

# 选择排序（升序，每趟选最小值下标 k）
for i in range(n - 1):
    k = i
    for j in range(i + 1, n):
        if a[j] < a[k]:
            k = j
    if k != i:
        a[i], a[k] = a[k], a[i]`,
    exam_tips: [
      '分辨“冒泡”还是“选择”：看某趟之后是否除了端点归位外，其余逆序对也发生了局部位置调整（冒泡会改变无序区相对顺序，选择每趟只交换两个元素）。',
      '注意双向冒泡或带 flag 提前终止优化的变形题。',
      '若有重复关键字且涉及二级排序，冒泡排序保持相等元素原有相对顺序（稳定），选择排序可能打乱（不稳定）。'
    ],
    sort_order: 7
  },
  {
    id: 'it-ds-bsearch',
    subject_id: 'it',
    category_id: 'it-ds',
    title: '对分查找（二分查找）区间收敛',
    subtitle: '有序序列、i/j/m 指针折半缩小、查找次数与未找到时边界位置',
    exam_weight: '高频选考',
    difficulty: 2,
    animation_type: 'ds_bsearch',
    summary: '对分查找要求待查序列必须有序。每次将查找区间 [i, j] 的中点 m = (i + j) // 2 与目标值 key 比较，直接排除一半区间，时间复杂度为 O(log₂n)。',
    key_points: [
      { title: '核心模板与收敛条件', content: '循环条件 while i <= j:，计算 m = (i + j) // 2；若 key < a[m] 则 j = m - 1，若 key > a[m] 则 i = m + 1。', tip: '必须是 m-1 和 m+1，否则当 i == j 时可能陷入死循环！' },
      { title: '最大查找次数', content: '长度为 n 的有序表，对分查找最多比较 ⌊log₂n⌋ + 1 次。例如 n = 100 时最多 7 次，n = 1000 时最多 10 次。', tip: '2^k - 1 个元素构成满判定树，最多查 k 次。' },
      { title: '未找到时的 i 与 j 含义', content: '循环因 i > j 结束（此时 i == j + 1）：升序表中，i 指向第一个大于 key 的位置（即 key 的插入位置），j 指向最后一个小于 key 的位置。', tip: '浙江选考极其爱考“查找失败后循环结束时 i、j、m 的值”以及含重复元素时查最左/最右边界！' }
    ],
    code_snippet: `# 浙江选考标准升序对分查找模板
i, j = 0, len(a) - 1
found = -1
while i <= j:
    m = (i + j) // 2
    if a[m] == key:
        found = m
        break
    elif key < a[m]:
        j = m - 1       # 目标在左半区
    else:
        i = m + 1       # 目标在右半区`,
    exam_tips: [
      '特别注意升序和降序的区别！降序表中若 key < a[m]，目标反而是在右半区（i = m + 1）。',
      '当查找“最左边界（第一个 >= key 的位置）”时，即使 a[m] == key 也不能 break，而是令 j = m - 1 继续向左收缩，最终返回 i。',
      '记住判定树画法：根节点为 m = (0 + n - 1) // 2，左子树为 [0, m-1]，右子树为 [m+1, n-1]。'
    ],
    sort_order: 8
  },

  // ================= 通用技术：金工工艺 =================
  {
    id: 'gt-metal-saw',
    subject_id: 'gt',
    category_id: 'gt-metal',
    title: '金工手锯锯割与起锯工艺',
    subtitle: '锯条安装方向、15°起锯角、推锯加压回拉不加压与台虎钳装夹规范',
    exam_weight: '高频选考',
    difficulty: 1,
    animation_type: 'gt_metal_saw',
    summary: '锯割是金工加工中切断金属或锯出槽口的基本工艺。规范的锯条安装（齿尖朝前）、起锯角度（约15°）、往复施力节奏（推锯加压、回拉不加压）直接决定锯缝质量与锯条寿命。',
    key_points: [
      { title: '锯条安装与松紧', content: '锯齿齿尖必须朝向前方（远离手柄方向）；张紧螺母旋紧适度，过松锯缝易歪斜，过紧易拉断锯条。', tip: '用手指轻弹锯条发出清脆声响说明松紧适度。' },
      { title: '起锯规范', content: '起锯角控制在 15° 左右，左手大拇指贴住锯条侧翼起导向定位作用，行程要短、压力要小，锯入 2~3mm 后再放平正常锯割。', tip: '起锯角过大容易蹦断锯齿！' },
      { title: '正常锯割节奏', content: '推锯加压（切削行程），回拉不加压（空行程，减少锯齿磨损）；锯程应不小于锯条长度的 2/3，频率约 20~40 次/分钟。', tip: '工件应夹持在台虎钳左侧，锯割线距钳口不宜过远以防振动。' }
    ],
    code_snippet: `【金工锯割核心参数速记】
1. 锯齿方向：齿尖朝前（推进方向切削）
2. 起锯角度：约 15°（左手拇指靠紧锯条导向）
3. 锯割行程：≥ 锯条全长的 2/3（充分利用锯条）
4. 施力规律：推锯加压切削，回拉轻轻提起不加压
5. 快锯断时：减小压力，放慢速度，左手扶住断料防掉落`,
    exam_tips: [
      '选考识图题常考“锯条装反（齿尖朝后）”、“手扶位置危险”、“工件伸出钳口过长产生抖动”等纠错判断。',
      '锯割薄板金属或细管时应选用细齿锯条，防止齿距大于壁厚导致崩齿。',
      '一般金工加工流程：划线 → 锯割 → 锉削 → 钻孔（或先钻孔再锯割内凹槽，视具体工件而定）。'
    ],
    sort_order: 1
  },
  {
    id: 'gt-metal-file',
    subject_id: 'gt',
    category_id: 'gt-metal',
    title: '金工锉削与双臂施力平衡',
    subtitle: '平锉/圆锉/半圆锉选用、推锉力矩平衡（左减右增）与安全操作规范',
    exam_weight: '核心必考',
    difficulty: 2,
    animation_type: 'gt_metal_file',
    summary: '锉削用于去除锯割后的毛刺、修正尺寸精度与加工平面/曲面。保持锉面水平的关键在于前推过程中实时调整左右手压力，使双手对工件支点的力矩始终平衡。',
    key_points: [
      { title: '推锉力矩平衡法则', content: '开始推进时：左手压力大、右手压力小；推至中间：两手压力相等；推至前端：左手压力小、右手压力大。回程不加压。', tip: '若两手压力不变，工件表面会被锉成中间凸起的弧形（塌边）！' },
      { title: '锉刀类型选择', content: '平锉修整平面与外角；圆锉加工圆孔和内凹圆弧；半圆锉兼顾较大内圆弧与平面；三角锉修整内锐角。', tip: '不能使用无木柄的锉刀，也不能把锉刀当撬棒或锤子用！' },
      { title: '切屑清理规范', content: '锉削产生的铁屑必须用钢丝刷顺着锉纹方向刷除，严禁用嘴吹或用手直接擦抹工件表面！', tip: '“用嘴吹铁屑”和“戴手套操作旋转机床”是浙江选考两大经典错误选项！' }
    ],
    code_snippet: `【锉削双臂施力动态方程】
设工件中心为支点，左手距支点距离 L1，右手距支点距离 L2：
• 起始阶段（L1小、L2大）：F左(大) × L1 ≈ F右(小) × L2
• 中间阶段（L1 ≈ L2）  ：F左(中) ≈ F右(中)
• 终止阶段（L1大、L2小）：F左(小) × L1 ≈ F右(大) × L2
结论：推锉时 左手压力由大变小，右手压力由小变大！`,
    exam_tips: [
      '测量平面度常用钢直尺或直角尺透光法检查，顺着锉痕方向观察有无漏光。',
      '半圆弧内槽先钻排孔或锯割，再用半圆锉或圆锉修整；腰形孔（长圆孔）通常先钻两端圆孔，再锯割中间并锉削修整。',
      '锉刀按齿纹粗细分为粗齿（软金属/粗加工）和细齿（硬金属/精加工）。'
    ],
    sort_order: 2
  },
  {
    id: 'gt-metal-drill-tap',
    subject_id: 'gt',
    category_id: 'gt-metal',
    title: '台钻钻孔与攻丝排屑原理',
    subtitle: '划线冲眼、平口钳夹紧、台钻安全规范及丝锥“正转半圈反转1/4圈”断屑',
    exam_weight: '高频选考',
    difficulty: 2,
    animation_type: 'gt_metal_drill_tap',
    summary: '钻孔与攻丝（加工内螺纹）是连接件制作的关键步骤。钻孔前必须冲眼定位并用平口钳夹紧工件；攻丝时需反复“正转半圈、反转1/4圈”折断铁屑并加润滑油，防止丝锥折断。',
    key_points: [
      { title: '钻孔标准四步法', content: '① 划线确定圆心；② 用样冲和铁锤“冲眼”（防止钻头打滑偏心）；③ 用平口钳夹紧工件；④ 启动台钻匀速进给钻孔。', tip: '钻孔安全红线：必须戴防护眼镜，严禁戴手套，严禁用手直接扶着工件钻孔！' },
      { title: '攻丝（内螺纹）操作要领', content: '先钻底孔（底孔直径 < 螺纹公称直径，如 M6 螺纹钻约 φ5mm 底孔）并倒角；攻丝开始须保持丝锥垂直，切入后每正转 1/2~1 圈，反转 1/4~1/2 圈断屑排屑。', tip: '攻丝用【丝锥 + 丝锥扳手】；套丝（外螺纹）用【板牙 + 板牙扳手】！' },
      { title: '底孔与公称直径关系', content: '钢件攻丝底孔直径 ≈ D - P（公称直径减螺距）。若底孔过大螺纹牙浅易滑丝，过小则丝锥极易拧断在孔内。', tip: '攻丝钢件时需滴加机油润滑冷却。' }
    ],
    code_snippet: `【钻孔 & 攻丝选考必背清单】
• 钻孔流程：划线 → 冲眼(样冲) → 装夹(平口钳) → 钻孔(台钻)
• 安全铁律：戴护目镜 ✔ | 戴手套 ✘ | 手扶工件 ✘
• 攻丝工具：丝锥 + 丝锥扳手（加工内螺纹，如螺母/螺纹孔）
• 套丝工具：板牙 + 板牙扳手（加工外螺纹，如螺杆）
• 排屑动作：顺时针转 1/2 圈切削 → 逆时针退 1/4 圈断屑`,
    exam_tips: [
      '选考加工流程题中，如果工件要先折弯后钻孔还是先钻孔后折弯？通常先钻孔再折弯（便于划线冲眼与平口钳平放装夹），除非折弯会严重拉变形孔位！',
      '记住样冲的用途是“钻孔前在圆心处冲出凹坑定位”，划针用于划直线，划规用于划圆弧。',
      '区分“圆孔、腰形孔、方孔”的加工工艺组合：方孔/内直角槽常需先钻工艺孔，再锯割或锉削。'
    ],
    sort_order: 3
  },

  // ================= 通用技术：木工工艺与结构力学 =================
  {
    id: 'gt-wood-mortise',
    subject_id: 'gt',
    category_id: 'gt-wood',
    title: '传统木工榫卯装配与拆解',
    subtitle: '透榫、燕尾榫、十字搭接榫的结构互锁原理与木工加工工具匹配',
    exam_weight: '高频选考',
    difficulty: 2,
    animation_type: 'gt_wood_mortise',
    summary: '榫卯是中国传统木工结构的精髓，凸出部分称为“榫（榫头）”，凹进部分称为“卯（榫眼）”。通过凹凸几何咬合实现不用钉胶的刚性或半刚性连接，具有极强的抗拉、抗剪与抗扭能力。',
    key_points: [
      { title: '直榫 / 透榫', content: '榫头贯穿整个榫眼，装配后两端齐平。擅长承受垂直方向的剪切力和弯曲力矩，广泛用于桌腿与横枨连接。', tip: '加工榫眼通常先钻孔去料，再用木工凿（方凿）和木槌凿修平整。' },
      { title: '燕尾榫（防脱锁紧）', content: '榫头呈梯形（外宽内窄），只能沿唯一垂直方向滑入装配，装配后在水平拉力方向实现机械自锁，绝不脱出！', tip: '抽屉面板与侧板连接、相框转角最常用燕尾榫。' },
      { title: '十字搭接榫', content: '两根等厚木料各自锯去一半厚度（半槽），交叉嵌入后表面齐平，极大增强交叉节点的抗扭稳定性。', tip: '木工锯割通常用框锯或板锯，表面平整用木工刨（刨削顺木纹方向推刨）。' }
    ],
    code_snippet: `【木工连接方式与工具速查】
• 榫卯连接：可拆卸/半永久，强度高、不变形（框锯 + 木工凿 + 木槌）
• 燕尾榫特点：梯形斜面机械自锁 → 抗水平拉脱能力极强
• 刨削要领：顺着木材纹理方向刨削，逆纹易撕裂起毛刺
• 选考高频：木料画线用铅笔/木工墨斗，金属画线才用划针！`,
    exam_tips: [
      '浙江选考草图设计题中，木质结构连接处画出清晰的榫头、榫眼或燕尾槽能拿高分！',
      '区分连接类型：榫卯连接（通常为不可随意转动的刚连接）、合页/松螺栓连接（可相对转动的铰连接）。',
      '注意木材的各向异性：顺纹抗拉/抗压强度远高于横纹强度，榫头长度方向应顺着木纹！'
    ],
    sort_order: 4
  },
  {
    id: 'gt-wood-forces',
    subject_id: 'gt',
    category_id: 'gt-wood',
    title: '构件基本受力与形变原理',
    subtitle: '拉力、压力、剪切力、弯曲力、扭转力五种基本受力实时形变可视化',
    exam_weight: '核心必考',
    difficulty: 2,
    animation_type: 'gt_wood_forces',
    summary: '构件在荷载作用下会产生五种基本受力形式：受拉、受压、受剪切、受弯曲、受扭转。准确分析连杆、销轴、悬臂梁及支架在工作时的主要受力形式，是浙江通用技术选择题的必考题型。',
    key_points: [
      { title: '拉力与压力（轴向力）', content: '拉力沿杆轴向外拉伸（构件伸长变细）；压力沿杆轴向内挤压（构件缩短变粗，细长压杆还需防失稳屈曲）。', tip: '两端铰接且中间不受外力的直杆（二力杆）只受拉力或压力！' },
      { title: '剪切力（错动趋势）', content: '一对大小相等、方向相反、作用线极近的力，使构件横截面产生错动剪断趋势。', tip: '剪刀剪纸、连接件中的【销轴 / 铆钉 / 螺栓杆部】最典型承受剪切力！' },
      { title: '弯曲力与扭转力', content: '弯曲力垂直于杆轴使构件弯折（上拉下压或上压下拉）；扭转力由绕轴相反力偶引起，使截面相对扭转。', tip: '悬臂梁、扁担、跳水板主要受弯曲；拧螺丝时的螺丝刀杆、传动轴主要受扭转。' }
    ],
    code_snippet: `【浙江选考受力分析判断口诀】
1. 二力杆（两端铰接直杆）→ 只受【拉】或【压】
2. 销轴 / 铆钉 / 螺栓横截面 → 受【剪切】
3. 悬臂杆 / 桥梁 / 支架横梁 → 受【弯曲】
4. 转动轴 / 门把手转轴 / 丝锥柄 → 受【扭转】
5. 实心杆弯成“L型”受压 → 拐角处叠加【弯曲】+【压/拉】`,
    exam_tips: [
      '连杆机构受力分析步骤：先看执行端运动方向，再逆推主动推杆是推（受压）还是拉（受拉），最后判断支点销轴（受剪切）与非直杆/中间受力杆（受弯曲）。',
      '稳定性三要素：重心高低、支撑面大小（注意是支撑点连成的多边形面积，不是接触面积）、结构形状（三角形最稳定）。',
      '强度三要素：材料、形状（工字钢/空心管抗弯强）、连接方式。'
    ],
    sort_order: 5
  },

  // ================= 通用技术：电子控制与电路原理 =================
  {
    id: 'gt-circuit-transistor',
    subject_id: 'gt',
    category_id: 'gt-circuit',
    title: '三极管开关与光控继电器电路',
    subtitle: '光敏电阻分压、NPN 三极管截止/饱和切换、继电器吸合与续流二极管保护',
    exam_weight: '选考压轴',
    difficulty: 3,
    animation_type: 'gt_circuit_transistor',
    summary: '以传感器（光敏/热敏电阻）分压驱动 NPN 三极管开关，再控制电磁继电器通断大功率负载，是浙江通用技术《电子控制技术》最核心的压轴电路模型。',
    key_points: [
      { title: 'NPN 三极管三种状态', content: '硅管导通阈值 Ube ≈ 0.7V。当 Ub < 0.5V 时三极管【截止】（Ic ≈ 0，相当于开关断开）；当 Ib 足够大满足 Ic ≈ β·Ib 达到饱和上限时【饱和】（Uce ≈ 0.3V，相当于开关闭合）。', tip: '电子开关电路只工作在“截止”和“饱和”两个极端状态！' },
      { title: '光敏电阻分压与 Rp 调节', content: '光照增强 → 光敏电阻 Rg 阻值减小。在“上偏置电阻 Rp + 下光敏电阻 Rg”光控夜灯电路中：天黑 → Rg 变大 → 基极电位 Ub 升高 → V1 饱和导通 → 继电器吸合开灯！', tip: '调大 Rp 会降低分压点 Ub，需要更暗（Rg 更大）才能触发开灯！' },
      { title: '续流保护二极管 VD', content: '继电器线圈属于大电感，在三极管突然截止瞬间会产生极高反向自感电动势。并联反向二极管 VD 提供泄放回路，防止高压击穿三极管 V1！', tip: '二极管必须“负极接 Vcc、正极接三极管集电极”（反偏并联），接反会短路烧毁！' }
    ],
    code_snippet: `【光控夜灯电路逻辑链（上 Rp 下 Rg + NPN）】
1. 夜晚降临 → 光照强度 ↓ → 光敏电阻 Rg ↑
2. 分压关系：Ub = Vcc × Rg / (Rp + Rg) → Ub ↑
3. 当 Ub ≥ 0.7V → 基极电流 Ib 产生 → 三极管 V1 饱和导通
4. 集电极电流 Ic 流过继电器线圈 J → 电磁铁吸合常开触点
5. 负载电路接通 → 路灯点亮！
* 调节规律：若想天“更暗”才亮，需调大 Rp（或减小下偏置电阻）`,
    exam_tips: [
      '选考必考“阈值调节方向题”：先写出目标状态（如更暗 = Rg 更大），保持临界触发电压 Ub 不变，由分压比 Rg/Rp = 常数 立刻推出 Rp 必须同向调大！',
      '若继电器线圈在三极管发射极（射极输出器）而非集电极，要特别注意是否存在电压负反馈导致继电器难以可靠吸合。',
      '三极管型号识别：箭头朝外是 NPN（高电平导通），箭头朝内是 PNP（低电平导通）。'
    ],
    sort_order: 6
  },
  {
    id: 'gt-circuit-logic',
    subject_id: 'gt',
    category_id: 'gt-circuit',
    title: '数字逻辑门与电压比较器波形',
    subtitle: '与/或/非/与非门真值表与时序波形图、电压比较器 V+/V- 模拟转数字原理',
    exam_weight: '高频选考',
    difficulty: 2,
    animation_type: 'gt_circuit_logic',
    summary: '数字电路用高电平（1）和低电平（0）进行逻辑运算；电压比较器则作为模拟传感器信号与数字逻辑门之间的桥梁，根据同相端 V+ 与反相端 V- 的电位差输出纯粹的高/低电平。',
    key_points: [
      { title: '基本逻辑门核心口诀', content: '与门（AND）：有0出0，全1出1；或门（OR）：有1出1，全0出0；非门（NOT）：输入输出相反；与非门（NAND）：有0出1，全1出0。', tip: '将与非门的两个输入端并接（或一端接高电平1），即可当成非门使用！' },
      { title: '逻辑电路化简与等效', content: '利用摩根定律：¬(A·B) = ¬A + ¬B，¬(A+B) = ¬A · ¬B。浙江选考极常考查用一块四2输入与非门芯片（74LS00）搭建各种控制逻辑。', tip: '记住：与非门是“万能门”，可以组合出与、或、非任意逻辑！' },
      { title: '电压比较器规则', content: '当同相输入端电位 V+ > 反相输入端电位 V- 时，输出高电平（1）；当 V+ < V- 时，输出低电平（0）。', tip: '比较器常与双限区间控制（如温度上下限恒温控制）结合出现在大题中！' }
    ],
    code_snippet: `【逻辑门 & 比较器核心规则】
• AND  (Y = A · B)    : 全 1 出 1，有 0 出 0
• OR   (Y = A + B)    : 有 1 出 1，全 0 出 0
• NOT  (Y = A')       : 0 变 1，1 变 0
• NAND (Y = (A · B)') : 有 0 出 1，全 1 出 0 (万能门)
• 电压比较器：
    若 V+ > V-  ==>  Vo = 高电平 (Vcc / 逻辑 1)
    若 V+ < V-  ==>  Vo = 低电平 (0V  / 逻辑 0)`,
    exam_tips: [
      '画时序图（波形图）时，按时间轴把输入跳变沿逐段切分，逐区间套用逻辑口诀即可 100% 准确。',
      '遇到“上下限区间控制（如温度低于 20℃ 加热，高于 30℃ 停止，20~30℃ 保持原状态）”必须引入触发器或自锁反馈电路！',
      '注意高电平有效与低电平有效：若 LED 阳极接 Vcc、阴极接门电路输出，则输出【低电平 0】时 LED 才发光！'
    ],
    sort_order: 7
  }
];

const quizzes = [
  // it-py-slice
  {
    lesson_id: 'it-py-slice',
    question: '已知字符串 s = "ZheJiang2026"，则 Python 表达式 s[-4:-1] + s[3:0:-1] 的结果是（ ）',
    options: ['"202Jeh"', '"2026ehZ"', '"202ehZ"', '"202Jhe"'],
    answer_index: 0,
    explanation: 's[-4:-1] 从倒数第4个字符 "2" 到倒数第2个字符 "2"（左闭右开不含 "6"），得 "202"；s[3:0:-1] 从索引3("J") 逆序到索引1("h")（不含索引0 "Z"），依次为 "J","e","h"，拼接得 "202Jeh"。',
    source_tag: '浙江选考模拟'
  },
  {
    lesson_id: 'it-py-slice',
    question: '执行语句 a = [1, 2, 3]; b = a; c = a[:]; b[1] = 9 后，表达式 a[1] + c[1] 的值为（ ）',
    options: ['4', '11', '18', '报错'],
    answer_index: 1,
    explanation: 'b = a 属于引用赋值，a 与 b 共享同一列表，因此 b[1] = 9 使 a[1] 也变为 9；c = a[:] 创建了新列表，c[1] 仍为 2，故 9 + 2 = 11。',
    source_tag: '经典真题变式'
  },
  // it-py-flow
  {
    lesson_id: 'it-py-flow',
    question: '阅读代码：s = 0; for i in range(1, 8, 2): if i == 5: continue; s += i。运行后 s 的值为（ ）',
    options: ['16', '11', '9', '4'],
    answer_index: 1,
    explanation: 'range(1, 8, 2) 依次产生 1, 3, 5, 7。当 i == 5 时执行 continue 跳过累加，因此 s = 1 + 3 + 7 = 11。',
    source_tag: '浙江学考真题变式'
  },
  {
    lesson_id: 'it-py-flow',
    question: '某段 while 循环如下：x = 1; while x < 10: x = x * 2。循环正常结束时，变量 x 的值是（ ）',
    options: ['8', '10', '16', '32'],
    answer_index: 2,
    explanation: 'x 依次变化为 1 → 2 → 4 → 8 → 16，当 x = 16 时不再满足 x < 10，退出循环，故结束时 x 为 16。',
    source_tag: '浙江选考模拟'
  },
  // it-py-recursion
  {
    lesson_id: 'it-py-recursion',
    question: '有递归函数 def f(n): if n <= 2: return n; return f(n-1) + f(n-2)。调用 f(5) 的返回值是（ ）',
    options: ['5', '7', '8', '13'],
    answer_index: 2,
    explanation: 'f(1)=1, f(2)=2, f(3)=2+1=3, f(4)=3+2=5, f(5)=5+3=8。注意本题基准条件 f(2)=2 而非 1。',
    source_tag: '浙江选考真题变式'
  },
  {
    lesson_id: 'it-py-recursion',
    question: '执行递归函数 def g(n): if n > 0: g(n // 2); print(n % 2, end="")。调用 g(6) 的输出结果是（ ）',
    options: ['011', '110', '101', '010'],
    answer_index: 1,
    explanation: 'print 位于递归调用之后，按回归弹栈顺序输出。压栈顺序 n=6→3→1→0，弹栈依次输出 1%2=1, 3%2=1, 6%2=0，即 6 的二进制 "110"。',
    source_tag: '经典压轴变式'
  },
  // it-ds-linkedlist
  {
    lesson_id: 'it-ds-linkedlist',
    question: '使用二维列表 data 模拟单向链表（data[p][0] 存数据，data[p][1] 存后继指针），在节点 p 之后插入新节点 q，正确的语句顺序是（ ）',
    options: [
      'data[p][1] = q; data[q][1] = data[p][1]',
      'data[q][1] = data[p][1]; data[p][1] = q',
      'data[q][1] = p; data[p][1] = q',
      'data[p][1] = data[q][1]; data[q][1] = p'
    ],
    answer_index: 1,
    explanation: '插入节点遵循“先连后、再断前”原则：先让 q 指向 p 原来的后继 data[p][1]，再让 p 的后继指向 q，避免后继链表丢失。',
    source_tag: '浙江选考高频原题'
  },
  {
    lesson_id: 'it-ds-linkedlist',
    question: '关于数组与链表的比较，下列说法正确的是（ ）',
    options: [
      '链表可以通过下标在 O(1) 时间内随机访问任意节点',
      '数组在头部插入一个元素的时间复杂度为 O(1)',
      '链表在已知前驱节点的情况下插入或删除节点不需要移动大量元素',
      '链表的物理存储空间必须是连续的'
    ],
    answer_index: 2,
    explanation: '链表节点物理上离散分布，不支持 O(1) 随机访问；但已知前驱节点时插入/删除只需改写指针，无需移动数据元素。',
    source_tag: '浙江选考模拟'
  },
  // it-ds-stack-queue
  {
    lesson_id: 'it-ds-stack-queue',
    question: '若元素 1、2、3、4 依次进栈（期间可随时出栈），则下列不可能得到的出栈序列是（ ）',
    options: ['1, 2, 3, 4', '2, 4, 3, 1', '3, 2, 4, 1', '3, 1, 4, 2'],
    answer_index: 3,
    explanation: '当 3 第一个出栈时，1 和 2 必然已在栈中且 2 在 1 上方，因此在 3 之后 2 必须先于 1 出栈，绝不可能出现 "3, 1, ..." 的顺序。',
    source_tag: '浙江选考必考题型'
  },
  {
    lesson_id: 'it-ds-stack-queue',
    question: '长度为 8 的数组实现循环队列，队首指针 head = 5，队尾指针 tail = 2（指向下一个入队空位），则当前队列中共有元素（ ）个。',
    options: ['3', '4', '5', '6'],
    answer_index: 2,
    explanation: '循环队列元素个数公式为 (tail - head + n) % n = (2 - 5 + 8) % 8 = 5 个（分别在下标 5, 6, 7, 0, 1）。',
    source_tag: '浙江选考模拟'
  },
  // it-ds-btree
  {
    lesson_id: 'it-ds-btree',
    question: '一棵二叉树中，度为 2 的节点有 6 个，度为 1 的节点有 3 个，则该二叉树的叶子节点（度为 0）个数为（ ）',
    options: ['5', '6', '7', '10'],
    answer_index: 2,
    explanation: '根据二叉树基本性质 n0 = n2 + 1，叶子节点数与度为 1 的节点数无关，故 n0 = 6 + 1 = 7。',
    source_tag: '浙江选考高频真题'
  },
  {
    lesson_id: 'it-ds-btree',
    question: '某二叉树的前序遍历序列为 A B D E C F，中序遍历序列为 D B E A F C，则其后序遍历序列为（ ）',
    options: ['D E B F C A', 'D B E F C A', 'E D B C F A', 'D E F B C A'],
    answer_index: 0,
    explanation: '由前序知根为 A；中序中 A 左侧 DBE 为左子树，右侧 FC 为右子树。递归拆解：左子树根为 B（左D右E），后序 DEB；右子树根为 C（左F），后序 FC；合并后序为 D E B F C A。',
    source_tag: '浙江选考真题变式'
  },
  // it-ds-sorting
  {
    lesson_id: 'it-ds-sorting',
    question: '对数组 [5, 2, 8, 1, 4] 进行升序“选择排序”（每趟选最小元素交换到前面），经过 2 趟排序后的数组状态为（ ）',
    options: ['[1, 2, 5, 8, 4]', '[1, 2, 8, 5, 4]', '[2, 1, 4, 5, 8]', '[1, 2, 4, 5, 8]'],
    answer_index: 1,
    explanation: '第1趟找到最小值1（下标3）与下标0的5交换，得 [1, 2, 8, 5, 4]；第2趟在 [2, 8, 5, 4] 中最小值为2（已在下标1），无需交换，故2趟后仍为 [1, 2, 8, 5, 4]。',
    source_tag: '浙江选考模拟'
  },
  {
    lesson_id: 'it-ds-sorting',
    question: '对 6 个元素进行常规升序冒泡排序（无提前终止优化），总共需要进行的相邻比较次数为（ ）',
    options: ['12', '15', '18', '30'],
    answer_index: 1,
    explanation: '冒泡排序共进行 n-1 = 5 趟，比较次数为 5 + 4 + 3 + 2 + 1 = n(n-1)/2 = 6×5/2 = 15 次。',
    source_tag: '浙江学考基础题'
  },
  // it-ds-bsearch
  {
    lesson_id: 'it-ds-bsearch',
    question: '在升序数组 a = [3, 7, 12, 18, 25, 31, 40] 中使用标准对分查找（m = (i+j)//2）查找 key = 20，查找失败退出循环时，指针 i 和 j 的值分别是（ ）',
    options: ['i=3, j=2', 'i=4, j=3', 'i=5, j=4', 'i=3, j=4'],
    answer_index: 1,
    explanation: '初值 i=0,j=6 → m=3(18<20) → i=4,j=6 → m=5(31>20) → i=4,j=4 → m=4(25>20) → j=3。此时 i=4 > j=3 退出循环（i指向25，j指向18）。',
    source_tag: '浙江选考经典原题'
  },
  {
    lesson_id: 'it-ds-bsearch',
    question: '对包含 50 个不同元素的有序表进行对分查找，查找任意一个元素最多需要比较（ ）次。',
    options: ['5', '6', '7', '25'],
    answer_index: 1,
    explanation: '最多比较次数为 ⌊log₂50⌋ + 1。因为 2⁵ = 32 ≤ 50 < 64 = 2⁶，所以 ⌊log₂50⌋ = 5，5 + 1 = 6 次。',
    source_tag: '浙江选考真题变式'
  },
  // gt-metal-saw
  {
    lesson_id: 'gt-metal-saw',
    question: '在金工手锯锯割钢条的操作中，下列说法符合工艺规范的是（ ）',
    options: [
      '安装锯条时应使锯齿齿尖朝向手柄方向',
      '起锯角度应保持在 45° 左右以快速切入',
      '推锯时施加压力，回拉时不加压，且锯程不小于锯条长度的 2/3',
      '为了省力，工件应尽量伸出虎钳口较长一段距离'
    ],
    answer_index: 2,
    explanation: '锯条应齿尖朝前安装；起锯角约 15°；推锯加压、回拉不加压且锯程 ≥ 2/3；工件应夹紧在虎钳左侧且锯缝尽量靠近钳口防抖动。',
    source_tag: '浙江选考真题变式'
  },
  {
    lesson_id: 'gt-metal-saw',
    question: '小明在锯割薄壁金属管时，发现锯齿极易卡住甚至崩齿，最合理的改进措施是（ ）',
    options: ['换用粗齿锯条并加大下压力', '换用细齿锯条并适当减小压力', '把锯条装反以便反向磨削', '将锯条调松以增加弹性'],
    answer_index: 1,
    explanation: '薄壁金属应选用细齿锯条，确保同时有两个以上锯齿接触壁厚，避免管壁卡入齿槽导致崩齿。',
    source_tag: '浙江选考模拟'
  },
  // gt-metal-file
  {
    lesson_id: 'gt-metal-file',
    question: '使用平锉对水平夹持的钢件表面进行推锉加工时，为了保证锉削面平整，向前推进过程中双手压力的正确变化是（ ）',
    options: [
      '左手压力由小变大，右手压力由大变小',
      '左手压力由大变小，右手压力由小变大',
      '左右手始终保持同样大小的压力',
      '推和拉的往复过程中都保持较大下压力'
    ],
    answer_index: 1,
    explanation: '前推时锉刀重心不断前移，左手压力需由大变小、右手压力需由小变大，以维持力矩平衡避免工件两端被锉塌；回程不加压。',
    source_tag: '浙江选考高频真题'
  },
  {
    lesson_id: 'gt-metal-file',
    question: '关于金工锉削的安全与清理操作，下列做法正确的是（ ）',
    options: [
      '直接用嘴吹走工件表面的细碎铁屑',
      '用手掌轻轻抹去锉刀齿槽里的铁屑',
      '使用钢丝刷顺着锉纹方向清理铁屑',
      '锉削时必须戴棉线手套防止划伤手'
    ],
    answer_index: 2,
    explanation: '严禁用嘴吹（易入眼）或用手抹铁屑（易扎伤），应使用钢丝刷顺锉纹清理。',
    source_tag: '浙江学考必考题'
  },
  // gt-metal-drill-tap
  {
    lesson_id: 'gt-metal-drill-tap',
    question: '在 5mm 厚的钢板上加工一个 M6 螺纹通孔，合理的加工步骤与工具选择是（ ）',
    options: [
      '划线 → 冲眼 → 平口钳夹紧钻 φ5mm 底孔 → 倒角 → 用 M6 丝锥攻丝',
      '划线 → 戴手套手扶钻 φ6mm 孔 → 用 M6 板牙套丝',
      '划线 → 冲眼 → 钻 φ6.5mm 孔 → 用 M6 丝锥攻丝',
      '直接用 M6 丝锥在钢板上强行攻丝，无需钻底孔'
    ],
    answer_index: 0,
    explanation: '内螺纹需先钻小于公称直径的底孔（M6 常用 φ5mm），钻孔必须平口钳夹紧且禁戴手套，随后用丝锥攻丝。板牙是加工外螺纹的。',
    source_tag: '浙江选考真题变式'
  },
  {
    lesson_id: 'gt-metal-drill-tap',
    question: '攻丝操作中，每顺时针旋进 1/2~1 圈后需要逆时针倒转 1/4~1/2 圈，其主要目的是（ ）',
    options: ['检查螺纹深度是否达标', '使切屑折断并顺利排出，防止丝锥卡死折断', '让丝锥自动退出工件', '增大螺纹的螺距'],
    answer_index: 1,
    explanation: '攻丝时“正转半圈、反转1/4圈”是为了及时断屑排屑，避免铁屑堵塞沟槽导致脆硬的丝锥折断在孔内。',
    source_tag: '浙江选考模拟'
  },
  // gt-wood-mortise
  {
    lesson_id: 'gt-wood-mortise',
    question: '传统木工抽屉的侧板与面板连接常采用燕尾榫结构，其相比普通直榫最突出的力学优势是（ ）',
    options: ['加工最简单耗时最少', '能够抵抗拉出抽屉时的水平拉力而不脱开', '可以随意 360° 旋转调节角度', '无需使用木工凿即可完成'],
    answer_index: 1,
    explanation: '燕尾榫利用梯形斜面的机械互锁效应，在拉抽屉的方向上能够牢固自锁，抗拉脱性能极强。',
    source_tag: '浙江选考模拟'
  },
  {
    lesson_id: 'gt-wood-mortise',
    question: '手工加工一块实木板上的矩形通透榫眼，下列工具组合最合理的是（ ）',
    options: ['划针、钢锯、板牙', '铅笔、手电钻、木工凿、木槌', '样冲、台虎钳、丝锥', '划规、平锉、手锯'],
    answer_index: 1,
    explanation: '木工划线用铅笔/木工尺，加工通透方榫眼通常先用手电钻钻除大部分余料，再用木工凿配合木槌凿平四壁。',
    source_tag: '浙江选考真题变式'
  },
  // gt-wood-forces
  {
    lesson_id: 'gt-wood-forces',
    question: '如下图所示（常见折叠椅/连杆机构）：两端铰接的斜撑直杆在支撑重量时、连接两杆的金属销轴、以及水平坐板梁，它们的主要受力形式依次为（ ）',
    options: [
      '受压、受剪切、受弯曲',
      '受扭转、受拉、受压',
      '受弯曲、受扭转、受剪切',
      '受拉、受压、受扭转'
    ],
    answer_index: 0,
    explanation: '两端铰接的受压斜撑为二力杆主要受压；销轴横截面承受杆件错动力主要受剪切；水平坐板梁承受垂直压力主要受弯曲。',
    source_tag: '浙江选考经典原题'
  },
  {
    lesson_id: 'gt-wood-forces',
    question: '在用螺丝刀用力拧紧木螺钉的过程中，螺丝刀的金属刀杆主要承受的受力形式是（ ）',
    options: ['受拉和受剪切', '受压和受扭转', '受弯曲和受拉', '仅受剪切'],
    answer_index: 1,
    explanation: '拧螺钉时既需要轴向顶推防止打滑（受压），又需要旋转施力偶拧入螺钉（受扭转）。',
    source_tag: '浙江学考真题'
  },
  // gt-circuit-transistor
  {
    lesson_id: 'gt-circuit-transistor',
    question: '在经典光控夜灯电路（上偏置电位器 Rp、下偏置负特性光敏电阻 Rg 分压接 NPN 三极管基极，集电极接继电器线圈）中，若希望天“更暗一些”路灯才点亮，应如何调节 Rp？（ ）',
    options: ['调大 Rp 阻值', '调小 Rp 阻值', '增大电源电压 Vcc', '将继电器续流二极管反向接入'],
    answer_index: 0,
    explanation: '天更暗意味着临界点时 Rg 阻值更大。要保持临界导通电压 Ub = Vcc·Rg/(Rp+Rg) ≈ 0.7V 不变，Rp 与 Rg 比值需不变，故应同步调大 Rp。',
    source_tag: '浙江选考压轴真题'
  },
  {
    lesson_id: 'gt-circuit-transistor',
    question: '在三极管驱动直流电磁继电器的电路中，与继电器线圈反向并联一个二极管 VD 的主要作用是（ ）',
    options: [
      '给继电器线圈提供更大的吸合电流',
      '当三极管由导通变为截止时，为线圈自感反电动势提供泄放回路，保护三极管',
      '起到发光指示作用，提示继电器正在工作',
      '防止电源正负极接反导致整机烧毁'
    ],
    answer_index: 1,
    explanation: '继电器线圈是大电感，三极管突然截止时产生很高的反向自感电压，续流二极管 VD 可将能量泄放，防止击穿三极管集电结。',
    source_tag: '浙江选考高频必考'
  },
  // gt-circuit-logic
  {
    lesson_id: 'gt-circuit-logic',
    question: '某逻辑电路由一个 2 输入与非门构成，若将输入端 A 恒接高电平（1），则输入端 B 与输出端 Y 的逻辑关系相当于一个（ ）',
    options: ['与门', '或门', '非门', '缓冲器（Y=B）'],
    answer_index: 2,
    explanation: '当 A=1 时，与非门输出 Y = ¬(1 · B) = ¬B，即输入 B=0 时 Y=1，输入 B=1 时 Y=0，等效为非门。',
    source_tag: '浙江选考真题变式'
  },
  {
    lesson_id: 'gt-circuit-logic',
    question: '关于理想电压比较器的工作特性，当同相输入端电压 V+ = 3.2V、反相输入端电压 V- = 2.5V（单电源 5V 供电）时，输出端 Vo 约为（ ）',
    options: ['0V（低电平）', '0.7V', '2.5V', '5V（高电平）'],
    answer_index: 3,
    explanation: '电压比较器只要满足 V+ > V-，输出即饱和到正电源高电平（约 5V，逻辑 1）；当 V+ < V- 时输出低电平（约 0V，逻辑 0）。',
    source_tag: '浙江选考模拟'
  }
];

function seed() {
  initSchema();

  const insertSubject = db.prepare(`
    INSERT INTO subjects (id, name, subtitle, description, theme_color)
    VALUES (@id, @name, @subtitle, @description, @theme_color)
    ON CONFLICT(id) DO UPDATE SET
      name=excluded.name, subtitle=excluded.subtitle,
      description=excluded.description, theme_color=excluded.theme_color
  `);

  const insertCategory = db.prepare(`
    INSERT INTO categories (id, subject_id, name, code, sort_order)
    VALUES (@id, @subject_id, @name, @code, @sort_order)
    ON CONFLICT(id) DO UPDATE SET
      name=excluded.name, code=excluded.code, sort_order=excluded.sort_order
  `);

  const insertLesson = db.prepare(`
    INSERT INTO lessons (id, subject_id, category_id, title, subtitle, exam_weight, difficulty, animation_type, summary, key_points, code_snippet, exam_tips, sort_order)
    VALUES (@id, @subject_id, @category_id, @title, @subtitle, @exam_weight, @difficulty, @animation_type, @summary, @key_points, @code_snippet, @exam_tips, @sort_order)
    ON CONFLICT(id) DO UPDATE SET
      title=excluded.title, subtitle=excluded.subtitle, exam_weight=excluded.exam_weight,
      difficulty=excluded.difficulty, animation_type=excluded.animation_type,
      summary=excluded.summary, key_points=excluded.key_points,
      code_snippet=excluded.code_snippet, exam_tips=excluded.exam_tips, sort_order=excluded.sort_order
  `);

  const clearQuizzes = db.prepare('DELETE FROM quizzes');
  const insertQuiz = db.prepare(`
    INSERT INTO quizzes (lesson_id, question, options, answer_index, explanation, source_tag)
    VALUES (@lesson_id, @question, @options, @answer_index, @explanation, @source_tag)
  `);

  const tx = db.transaction(() => {
    for (const s of subjects) insertSubject.run(s);
    for (const c of categories) insertCategory.run(c);
    for (const l of lessons) {
      insertLesson.run({
        ...l,
        key_points: JSON.stringify(l.key_points),
        exam_tips: JSON.stringify(l.exam_tips)
      });
    }
    clearQuizzes.run();
    for (const q of quizzes) {
      insertQuiz.run({
        ...q,
        options: JSON.stringify(q.options)
      });
    }
  });

  tx();
  console.log(`Seeded ${subjects.length} subjects, ${categories.length} categories, ${lessons.length} lessons, and ${quizzes.length} quizzes into SQLite.`);
}

if (require.main === module) {
  seed();
}

module.exports = { seed };
