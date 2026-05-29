const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3456;
const DATA_FILE = path.join(__dirname, 'data', 'db.json');
const CONFIG_FILE = path.join(__dirname, 'data', 'config.json');

// 系统配置默认值
const defaultConfig = { password: 'crm888', companyName: '客户跟踪管理系统' };

// ========== 工具函数 ==========
function readJSON(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, 'utf-8')); }
  catch { return fallback; }
}
function writeJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf-8');
}
function uid() { return crypto.randomUUID().slice(0, 8); }

// 初始化数据文件
function initData() {
  if (!fs.existsSync(path.dirname(DATA_FILE))) fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  if (!fs.existsSync(DATA_FILE)) writeJSON(DATA_FILE, { customers: [], followups: [] });
  if (!fs.existsSync(CONFIG_FILE)) writeJSON(CONFIG_FILE, defaultConfig);
}
initData();

// ========== 中间件 ==========
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// 简单认证中间件
function auth(req, res, next) {
  const token = req.headers['x-auth-token'];
  const config = readJSON(CONFIG_FILE, defaultConfig);
  if (token === config.password) return next();
  // 也支持 cookie
  if (req.cookies && req.cookies.crm_token === config.password) return next();
  res.status(401).json({ error: '未授权，请先登录' });
}

// ========== API 路由 ==========

// 登录
app.post('/api/login', (req, res) => {
  const config = readJSON(CONFIG_FILE, defaultConfig);
  const { password } = req.body;
  if (password === config.password) {
    res.json({ success: true, token: config.password, companyName: config.companyName });
  } else {
    res.status(401).json({ error: '密码错误' });
  }
});

// 获取配置
app.get('/api/config', auth, (req, res) => {
  const config = readJSON(CONFIG_FILE, defaultConfig);
  res.json({ companyName: config.companyName });
});

// ===== 客户管理 =====

// 获取客户列表（支持搜索和筛选）
app.get('/api/customers', auth, (req, res) => {
  const db = readJSON(DATA_FILE);
  let customers = db.customers || [];
  const { search, status, overdue } = req.query;

  if (search) {
    const kw = search.toLowerCase();
    customers = customers.filter(c =>
      c.name.toLowerCase().includes(kw) ||
      (c.company || '').toLowerCase().includes(kw) ||
      (c.phone || '').includes(kw)
    );
  }
  if (status) {
    customers = customers.filter(c => c.status === status);
  }
  if (overdue === 'true') {
    const today = new Date().toISOString().slice(0, 10);
    customers = customers.filter(c => c.nextContact && c.nextContact < today);
  }
  if (overdue === 'today') {
    const today = new Date().toISOString().slice(0, 10);
    customers = customers.filter(c => c.nextContact === today);
  }

  // 排序：有下次联系日期的排前面
  customers.sort((a, b) => {
    if (a.nextContact && !b.nextContact) return -1;
    if (!a.nextContact && b.nextContact) return 1;
    if (a.nextContact && b.nextContact) return a.nextContact.localeCompare(b.nextContact);
    return b.createdAt.localeCompare(a.createdAt);
  });

  res.json(customers);
});

// 获取单个客户
app.get('/api/customers/:id', auth, (req, res) => {
  const db = readJSON(DATA_FILE);
  const customer = (db.customers || []).find(c => c.id === req.params.id);
  if (!customer) return res.status(404).json({ error: '客户不存在' });
  res.json(customer);
});

// 创建客户
app.post('/api/customers', auth, (req, res) => {
  const db = readJSON(DATA_FILE);
  const customer = {
    id: uid(),
    name: req.body.name || '',
    company: req.body.company || '',
    position: req.body.position || '',
    phone: req.body.phone || '',
    source: req.body.source || '',
    status: req.body.status || '新线索',
    nextContact: req.body.nextContact || '',
    notes: req.body.notes || '',
    createdAt: new Date().toISOString().slice(0, 10),
    updatedAt: new Date().toISOString()
  };
  db.customers = db.customers || [];
  db.customers.push(customer);
  writeJSON(DATA_FILE, db);
  res.json(customer);
});

// 更新客户
app.put('/api/customers/:id', auth, (req, res) => {
  const db = readJSON(DATA_FILE);
  const idx = (db.customers || []).findIndex(c => c.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: '客户不存在' });

  const allowed = ['name', 'company', 'position', 'phone', 'source', 'status', 'nextContact', 'notes'];
  allowed.forEach(k => { if (req.body[k] !== undefined) db.customers[idx][k] = req.body[k]; });
  db.customers[idx].updatedAt = new Date().toISOString();
  writeJSON(DATA_FILE, db);
  res.json(db.customers[idx]);
});

// 删除客户
app.delete('/api/customers/:id', auth, (req, res) => {
  const db = readJSON(DATA_FILE);
  db.customers = (db.customers || []).filter(c => c.id !== req.params.id);
  db.followups = (db.followups || []).filter(f => f.customerId !== req.params.id);
  writeJSON(DATA_FILE, db);
  res.json({ success: true });
});

// ===== 跟进记录 =====

// 获取某客户的跟进记录
app.get('/api/customers/:id/followups', auth, (req, res) => {
  const db = readJSON(DATA_FILE);
  const followups = (db.followups || [])
    .filter(f => f.customerId === req.params.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json(followups);
});

// 添加跟进记录
app.post('/api/customers/:id/followups', auth, (req, res) => {
  const db = readJSON(DATA_FILE);
  const followup = {
    id: uid(),
    customerId: req.params.id,
    date: req.body.date || new Date().toISOString().slice(0, 10),
    method: req.body.method || '电话',
    content: req.body.content || '',
    nextPlan: req.body.nextPlan || '',
    createdAt: new Date().toISOString()
  };
  db.followups = db.followups || [];
  db.followups.push(followup);

  // 如果有填下次联系时间，同步更新客户
  if (req.body.nextContactDate) {
    const custIdx = (db.customers || []).findIndex(c => c.id === req.params.id);
    if (custIdx !== -1) {
      db.customers[custIdx].nextContact = req.body.nextContactDate;
      db.customers[custIdx].updatedAt = new Date().toISOString();
    }
  }

  writeJSON(DATA_FILE, db);
  res.json(followup);
});

// 更新跟进记录
app.put('/api/followups/:id', auth, (req, res) => {
  const db = readJSON(DATA_FILE);
  const idx = (db.followups || []).findIndex(f => f.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: '记录不存在' });

  const allowed = ['date', 'method', 'content', 'nextPlan'];
  allowed.forEach(k => { if (req.body[k] !== undefined) db.followups[idx][k] = req.body[k]; });
  writeJSON(DATA_FILE, db);
  res.json(db.followups[idx]);
});

// 删除跟进记录
app.delete('/api/followups/:id', auth, (req, res) => {
  const db = readJSON(DATA_FILE);
  db.followups = (db.followups || []).filter(f => f.id !== req.params.id);
  writeJSON(DATA_FILE, db);
  res.json({ success: true });
});

// ===== 统计 =====
app.get('/api/stats', auth, (req, res) => {
  const db = readJSON(DATA_FILE);
  const customers = db.customers || [];
  const today = new Date().toISOString().slice(0, 10);
  const threeDays = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);

  const stats = {
    total: customers.length,
    newLeads: customers.filter(c => c.status === '新线索').length,
    contacted: customers.filter(c => c.status === '已联系').length,
    inProgress: customers.filter(c => c.status === '沟通中').length,
    quoted: customers.filter(c => c.status === '已报价').length,
    closed: customers.filter(c => c.status === '已成交').length,
    lost: customers.filter(c => c.status === '已流失').length,
    overdue: customers.filter(c => c.nextContact && c.nextContact < today).length,
    today: customers.filter(c => c.nextContact === today).length,
    upcoming: customers.filter(c => c.nextContact && c.nextContact > today && c.nextContact <= threeDays).length,
    followupCount: (db.followups || []).length
  };
  res.json(stats);
});

// ===== 数据导出导入 =====
app.get('/api/export', auth, (req, res) => {
  const db = readJSON(DATA_FILE);
  res.setHeader('Content-Disposition', 'attachment; filename=crm-backup.json');
  res.json(db);
});

app.post('/api/import', auth, (req, res) => {
  const { data } = req.body;
  if (!data || !data.customers) return res.status(400).json({ error: '数据格式无效' });

  // 合并而不是覆盖
  const db = readJSON(DATA_FILE);
  const existingIds = new Set((db.customers || []).map(c => c.id));
  const newCustomers = (data.customers || []).filter(c => !existingIds.has(c.id));
  db.customers = [...(db.customers || []), ...newCustomers];

  const existingFids = new Set((db.followups || []).map(f => f.id));
  const newFollowups = (data.followups || []).filter(f => !existingFids.has(f.id));
  db.followups = [...(db.followups || []), ...newFollowups];

  writeJSON(DATA_FILE, db);
  res.json({ success: true, added: { customers: newCustomers.length, followups: newFollowups.length } });
});

// 启动服务
app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n✅ CRM 系统已启动`);
  console.log(`   本地访问: http://localhost:${PORT}`);
  console.log(`   局域网访问: http://0.0.0.0:${PORT}`);
  console.log(`   默认密码: crm888\n`);
});
