/**
 * Renders desktop/icon.png (512px) from client/public/favicon.svg on the app's dark tile.
 * Run with: npx electron scripts/make-desktop-icon.cjs
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

app.whenReady().then(async () => {
    const svg = fs.readFileSync(path.join(__dirname, '..', 'client', 'public', 'favicon.svg'), 'utf8');
    const win = new BrowserWindow({ show: false });
    await win.loadURL('about:blank');
    const dataUrl = await win.webContents.executeJavaScript(`(async () => {
        const img = new Image();
        img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};
        await img.decode();
        const S = 512, r = 110, c = document.createElement('canvas');
        c.width = c.height = S;
        const g = c.getContext('2d');
        g.fillStyle = '#14141c';
        g.beginPath(); g.moveTo(r, 0); g.arcTo(S, 0, S, S, r); g.arcTo(S, S, 0, S, r); g.arcTo(0, S, 0, 0, r); g.arcTo(0, 0, S, 0, r); g.closePath(); g.fill();
        const h = 330, w = h * 187.63 / 210.6;
        g.drawImage(img, (S - w) / 2 + 14, (S - h) / 2, w, h);
        return c.toDataURL('image/png');
    })()`);
    fs.writeFileSync(path.join(__dirname, '..', 'desktop', 'icon.png'), Buffer.from(dataUrl.split(',')[1], 'base64'));
    console.log('wrote desktop/icon.png');
    app.quit();
});
