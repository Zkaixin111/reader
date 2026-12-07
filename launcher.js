'use strict';
/**
 * 网文阅读器 · 启动器
 * 作用：清除 ELECTRON_RUN_AS_NODE 环境变量后启动 Electron 应用。
 * （WorkBuddy 等 Electron 宿主会给子进程带上该变量，不清除会导致应用以纯 Node 模式启动而崩溃。）
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const isPackaged = fs.existsSync(path.join(__dirname, 'dist'));
let exe, args;

if (isPackaged) {
  // 打包后的独立 exe
  const dirs = fs.readdirSync(path.join(__dirname, 'dist'));
  const appDir = path.join(__dirname, 'dist', dirs.find(d => d.toLowerCase().indexOf('win32') > -1) || dirs[0]);
  exe = path.join(appDir, '网文阅读器.exe');
  args = [];
} else {
  // 开发模式：用本地 electron
  exe = path.join(__dirname, 'node_modules', 'electron', 'dist', 'electron.exe');
  args = [__dirname];
}

const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
// 打包 Electron 不支持 NODE_OPTIONS，宿主注入的 --require 会让应用异常
delete env.NODE_OPTIONS;

// WorkBuddy 等 Electron 宿主会话里 GPU 进程不稳定，注入变量存在时关闭硬件加速
const hostInjected = !!(process.env.ELECTRON_RUN_AS_NODE || process.env.NODE_OPTIONS);
if (hostInjected && isPackaged) {
  args.push('--disable-gpu', '--disable-software-rasterizer', '--no-sandbox', '--disable-dev-shm-usage');
}

// detached + unref：让应用窗口完全独立，启动器退出后窗口依然运行
const child = spawn(exe, args, { cwd: __dirname, env: env, detached: true, stdio: 'ignore' });
child.on('error', e => { console.error('启动失败:', e.message); process.exit(1); });
child.unref();
