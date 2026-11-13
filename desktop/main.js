// Electron shell: one window around the same index.html the browser and the APK use
const { app, BrowserWindow, Menu } = require('electron'), path = require('path');
app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  new BrowserWindow({ width: 1280, height: 800, title: 'sturqnet', icon: path.join(__dirname, 'icon.png') }).loadFile(path.join(__dirname, 'index.html'));
});
app.on('window-all-closed', () => app.quit());
