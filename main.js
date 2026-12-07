/**
 * 网文阅读器 · Electron 主进程
 * 内嵌本地 HTTP 服务 + 独立桌面窗口
 */
'use strict';
const { app, BrowserWindow, Menu, shell, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

// 在渲染进程加载前，先启动内嵌的本地服务（require 即启动监听）
require('./server.js');

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 780,
    minWidth: 720,
    minHeight: 520,
    title: '网文阅读器',
    backgroundColor: '#f4ecd8',
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true
    },
    show: false
  });

  // 去掉默认菜单栏，更像原生 App
  Menu.setApplicationMenu(null);

  mainWindow.loadURL('http://127.0.0.1:17890/');

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  // 外部链接用系统浏览器打开（图片查看等）
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  // 桌面程序：关闭窗口即退出
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
