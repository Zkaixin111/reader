/**
 * 网文阅读器 · 本地服务
 * 零第三方依赖，仅使用 Node 内置模块。
 * 数据落盘到 data/library.json，进度与书架长期保留。
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = 17890;
const HOST = '127.0.0.1';
// 页面始终从代码目录读取（源码与打包结构一致）
const PUBLIC_DIR = path.join(__dirname, 'public');
// 数据放用户主目录：跨平台、重新打包/升级都不丢，且可用环境变量覆盖。
const DATA_DIR = process.env.NOVEL_READER_DATA || path.join(os.homedir(), '.novel-reader');
const BOOKS_DIR = path.join(DATA_DIR, 'books');
const LIB_FILE = path.join(DATA_DIR, 'library.json');

/* ---------- 安全常量 ---------- */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ALLOWED_HOSTS = new Set([HOST + ':' + PORT, 'localhost:' + PORT, HOST, 'localhost']);
const MAX_TXT_BYTES = 50 * 1024 * 1024;  // 单本 TXT 上限 50MB
const MAX_JSON_BYTES = 1024 * 1024;       // 普通 JSON 请求上限 1MB
const ALLOWED_THEMES = ['paper', 'white', 'green', 'night'];
const ALLOWED_FONTS = ['sans', 'serif'];

[PUBLIC_DIR, BOOKS_DIR].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });

/* ---------- 数据层 ---------- */
let library = { books: [], activeId: null, settings: {} };
function loadLibrary() {
  try {
    if (fs.existsSync(LIB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LIB_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.books)) library = parsed;
    }
  } catch (e) { console.error('读取 library.json 失败:', e.message); }
}
function saveLibrary() {
  const tmp = LIB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(library, null, 2), 'utf8');
  fs.renameSync(tmp, LIB_FILE); // 原子写入，避免中途断电损坏
}
loadLibrary();

function safeId() {
  return require('crypto').randomBytes(12).toString('hex');
}
function isValidId(id) { return typeof id === 'string' && ID_RE.test(id); }
function bookFilePath(id) {
  // 纵深防御：即使外部调用忘记校验 id，也不允许跳出 BOOKS_DIR
  if (!isValidId(id)) throw new Error('无效的书 ID');
  const fp = path.join(BOOKS_DIR, id + '.txt');
  if (path.dirname(path.resolve(fp)) !== path.resolve(BOOKS_DIR)) throw new Error('无效的书 ID');
  return fp;
}

/* ---------- 章节解析（与前端一致，支持 # 前缀） ---------- */
const CHAPTER_RE = /^(?:#{1,6}\s*)?(第[零〇一二三四五六七八九十百千万两0-9]+[章节回卷篇部集].{0,60}|序章|序言|楔子|尾声|番外.{0,24}|后记|前言|引言|内容简介|Chapter\s+\d+.{0,40})$/i;
function decodeText(buf) {
  if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return buf.toString('utf8', 3);
  if (buf[0] === 0xFF && buf[1] === 0xFE) return buf.toString('utf16le', 2);
  if (buf[0] === 0xFE && buf[1] === 0xFF) {
    const swapped = Buffer.from(buf);
    for (let i = 2; i < swapped.length - 1; i += 2) { const t = swapped[i]; swapped[i] = swapped[i + 1]; swapped[i + 1] = t; }
    return swapped.toString('utf16le', 2);
  }
  const s = buf.toString('utf8');
  // 统计 UTF-8 解码后的替换字符占比：
  // 真正的 GBK/GB18030 文件被当 UTF-8 解码时，绝大多数汉字都会变成 \ufffd（占比很高）；
  // 而纯 UTF-8 文件里偶尔出现的个别损坏字节只占极小比例，不应因此误判为 GBK。
  const bad = (s.match(/\ufffd/g) || []).length;
  const ratio = bad / Math.max(s.length, 1);
  if (ratio < 0.01) return s; // UTF-8（容忍少量坏字节）
  try { return new TextDecoder('gb18030').decode(buf); } catch (e) { return s; }
}
function parseChapters(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const list = [];
  let cur = { title: '开头', lines: [] }, found = false;
  for (const raw of lines) {
    const t = raw.replace(/^\u3000/, ' ').trim();
    const title = t.replace(/^#{1,6}\s*/, '');
    if (CHAPTER_RE.test(t) && title.length <= 70) {
      if (found || cur.lines.some(l => l)) list.push(cur);
      cur = { title, lines: [] }; found = true;
    } else cur.lines.push(t);
  }
  list.push(cur);
  const filtered = list.filter(c => c.lines.some(l => l) || c.title !== '开头');
  return filtered.length ? filtered : [{ title: '全文', lines: lines.filter(l => l) }];
}
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
// 只允许安全的图片链接协议，阻断 javascript:/data: 等 XSS 载体
function safeImageUrl(raw) {
  const url = String(raw || '').replace(/&amp;/g, '&').trim();
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return url;
  } catch (e) {}
  return null;
}
function paragraphsHTML(lines) {
  const out = [];
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    const im = l.match(/^<img\s+src=["']([^"']+)["']\s*\/?>$/i);
    const url = im ? safeImageUrl(im[1]) : null;
    if (url) {
      out.push('<div class="illus"><img src="' + escapeHtml(url) + '" alt="插图" loading="lazy" ' +
        'onerror="this.style.display=\'none\';this.nextSibling.style.display=\'block\'">' +
        '<a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer" style="display:none">🔗 查看插图（图片加载失败）</a></div>');
    } else out.push('<p class="para">' + escapeHtml(l) + '</p>');
  }
  return out.join('');
}
function getBook(id) { return library.books.find(b => b.id === id); }

/* ---------- HTTP 工具 ---------- */
function json(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req, limit) {
  const max = limit || MAX_JSON_BYTES;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, settled = false;
    req.on('data', c => {
      if (settled) return;
      size += c.length;
      if (size > max) { settled = true; reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!settled) { settled = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', e => { if (!settled) { settled = true; reject(e); } });
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ico': 'image/x-icon' };
function serveStatic(res, filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) { res.writeHead(404); res.end('Not Found'); return; }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(filePath).pipe(res);
}
// Host 头白名单：阻断 DNS rebinding —— 恶意网页借浏览器访问本机服务
function isTrustedHost(req) {
  const host = String(req.headers.host || '').toLowerCase();
  return ALLOWED_HOSTS.has(host);
}
// 设置项白名单，避免任意字段/原型污染写入 library.json
function sanitizeSettings(input) {
  const src = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  const out = {};
  const num = (v, min, max, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
  };
  out.fs = num(src.fs, 14, 32, 19);
  out.lh = num(src.lh, 1.4, 2.6, 1.9);
  out.width = num(src.width, 560, 1100, 760);
  out.gap = num(src.gap, 0, 40, 14);
  out.theme = ALLOWED_THEMES.indexOf(src.theme) > -1 ? src.theme : 'paper';
  out.font = ALLOWED_FONTS.indexOf(src.font) > -1 ? src.font : 'sans';
  return out;
}

/* ---------- 路由 ---------- */
const server = http.createServer(async (req, res) => {
  try {
    // DNS rebinding / CSRF 防护：只接受本机 Host
    if (!isTrustedHost(req)) return json(res, 403, { error: 'Forbidden' });
    const u = new URL(req.url, 'http://' + HOST);
    const p = u.pathname;
    const method = req.method;

    if (p === '/' || p === '/index.html') return serveStatic(res, path.join(PUBLIC_DIR, 'index.html'));

    if (p === '/api/state' && method === 'GET') {
      return json(res, 200, {
        books: library.books.map(b => ({ id: b.id, name: b.name, chapters: b.chapters, progress: b.progress, addedAt: b.addedAt, size: b.size })),
        activeId: library.activeId, settings: library.settings || {}
      });
    }

    // 导入 TXT：请求体为原始字节，查询参数 name 为文件名
    if (p === '/api/import' && method === 'POST') {
      const buf = await readBody(req, MAX_TXT_BYTES);
      let name = u.searchParams.get('name') || '未命名.txt';
      try { name = decodeURIComponent(name); } catch (e) {}
      name = name.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200); // 清理控制字符、限制长度
      const text = decodeText(buf);
      const chapters = parseChapters(text);
      const id = safeId();
      fs.writeFileSync(bookFilePath(id), Buffer.from(text, 'utf8'));
      const book = { id, name, chapters: chapters.length, addedAt: Date.now(), size: buf.length, progress: { idx: 0, scroll: 0 } };
      library.books.push(book);
      library.activeId = id;
      saveLibrary();
      return json(res, 200, { ok: true, book });
    }

    // 章节目录（标题列表）
    if (p === '/api/chapters' && method === 'GET') {
      const id = u.searchParams.get('id');
      if (!isValidId(id)) return json(res, 400, { error: '无效的书 ID' });
      const b = getBook(id);
      if (!b) return json(res, 404, { error: '书籍不存在' });
      const text = fs.readFileSync(bookFilePath(b.id), 'utf8');
      const chapters = parseChapters(text);
      return json(res, 200, { titles: chapters.map((c, i) => (i + 1) + '. ' + c.title) });
    }

    // 单章内容
    if (p === '/api/chapter' && method === 'GET') {
      const id = u.searchParams.get('id');
      if (!isValidId(id)) return json(res, 400, { error: '无效的书 ID' });
      const b = getBook(id);
      if (!b) return json(res, 404, { error: '书籍不存在' });
      let idx = parseInt(u.searchParams.get('i') || '0', 10) || 0;
      const text = fs.readFileSync(bookFilePath(b.id), 'utf8');
      const chapters = parseChapters(text);
      idx = Math.max(0, Math.min(idx, chapters.length - 1));
      const ch = chapters[idx];
      return json(res, 200, {
        idx, title: ch.title, html: paragraphsHTML(ch.lines),
        total: chapters.length,
        prevDisabled: idx <= 0, nextDisabled: idx >= chapters.length - 1
      });
    }

    // 保存进度
    if (p === '/api/progress' && method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (!isValidId(body.id)) return json(res, 400, { error: '无效的书 ID' });
      const b = getBook(body.id);
      if (!b) return json(res, 404, { error: '书籍不存在' });
      b.progress = {
        idx: Math.max(0, parseInt(body.idx, 10) || 0),
        scroll: Math.max(0, parseInt(body.scroll, 10) || 0)
      };
      if (Number.isInteger(body.total) && body.total > 0) b.chapters = body.total;
      saveLibrary();
      return json(res, 200, { ok: true });
    }

    // 设置当前书
    if (p === '/api/active' && method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (isValidId(body.id) && getBook(body.id)) { library.activeId = body.id; saveLibrary(); }
      return json(res, 200, { ok: true });
    }

    // 保存阅读设置
    if (p === '/api/settings' && method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      library.settings = sanitizeSettings(body.settings);
      saveLibrary();
      return json(res, 200, { ok: true });
    }

    // 删除书籍（仅删除书架中登记的书，杜绝任意文件删除）
    if (p === '/api/book' && method === 'DELETE') {
      const id = u.searchParams.get('id');
      if (!isValidId(id)) return json(res, 400, { error: '无效的书 ID' });
      if (!getBook(id)) return json(res, 404, { error: '书籍不存在' });
      library.books = library.books.filter(b => b.id !== id);
      if (library.activeId === id) library.activeId = library.books.length ? library.books[0].id : null;
      try { fs.unlinkSync(bookFilePath(id)); } catch (e) {}
      saveLibrary();
      return json(res, 200, { ok: true });
    }

    return json(res, 404, { error: '未知接口' });
  } catch (e) {
    console.error('[请求处理失败]', e);
    // 对外只返回通用消息，避免泄露内部路径/堆栈等细节
    return json(res, 500, { error: '服务器内部错误' });
  }
});

server.listen(PORT, HOST, () => {
  console.log('网文阅读器已启动: http://' + HOST + ':' + PORT);
  console.log('数据目录: ' + DATA_DIR);
});
server.on('error', e => {
  if (e.code === 'EADDRINUSE') {
    // 已有实例在跑：不要退出，Electron 窗口仍会 loadURL 到现有服务正常显示
    console.log('服务已在运行（端口被占用），窗口将直接使用现有实例。');
  } else {
    console.error('启动失败:', e.message);
    process.exit(1);
  }
});
