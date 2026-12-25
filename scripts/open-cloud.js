'use strict';
const { spawn } = require('node:child_process');
const url = 'https://aeS-russia.github.io/arsegramm/';
const platform = process.platform;
const command = platform === 'win32' ? 'cmd' : platform === 'darwin' ? 'open' : 'xdg-open';
const args = platform === 'win32' ? ['/c', 'start', '', url] : [url];
const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
child.on('error', (error) => { console.error('Не удалось открыть Arsegramm Cloud:', error.message); process.exitCode = 1; });
child.unref();
