// Renders the CMP icon (dot-matrix vinyl) with Electron and writes build/icon.ico.
// Usage: npx electron build/make-icon.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const html = `<canvas id=c width=256 height=256></canvas><script>
const c=document.getElementById('c'),x=c.getContext('2d');
x.fillStyle='#07101a';x.beginPath();x.roundRect(0,0,256,256,48);x.fill();
x.strokeStyle='#8be9ff';x.lineWidth=6;x.shadowColor='#8be9ff';x.shadowBlur=14;x.beginPath();x.roundRect(8,8,240,240,42);x.stroke();x.shadowBlur=0;
const R=100,step=9,cx=128,cy=128;
for(let gy=-R;gy<=R;gy+=step)for(let gx=-R;gx<=R;gx+=step){const r=Math.hypot(gx,gy);if(r>R||r<17)continue;
 const t=Math.atan2(gy,gx);if(t>-0.95&&t<-0.45&&r>34)continue;
 let b=r<32?(r>28?1:0.85):0.5+0.2*Math.sin(r*0.5)+0.35*Math.pow(Math.abs(Math.cos(t-0.8)),6);if(r>R-8)b=1;
 x.globalAlpha=0.35+0.65*b;x.fillStyle='#eaf7ff';x.beginPath();x.arc(cx+gx,cy+gy,3.9*(0.45+0.55*b),0,7);x.fill();}
</script>`;
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, width: 256, height: 256, useContentSize: true, webPreferences: { offscreen: true } });
  await w.loadURL('data:text/html,' + encodeURIComponent('<body style="margin:0;background:transparent">' + html));
  const png = await w.webContents.executeJavaScript(`document.getElementById('c').toDataURL('image/png')`);
  const buf = Buffer.from(png.split(',')[1], 'base64');
  // ICO with a single embedded 256x256 PNG
  const hdr = Buffer.alloc(22);
  hdr.writeUInt16LE(0, 0); hdr.writeUInt16LE(1, 2); hdr.writeUInt16LE(1, 4);
  hdr.writeUInt8(0, 6); hdr.writeUInt8(0, 7); hdr.writeUInt8(0, 8); hdr.writeUInt8(0, 9);
  hdr.writeUInt16LE(1, 10); hdr.writeUInt16LE(32, 12); hdr.writeUInt32LE(buf.length, 14); hdr.writeUInt32LE(22, 18);
  fs.writeFileSync(path.join(__dirname, 'icon.png'), buf);
  fs.writeFileSync(path.join(__dirname, 'icon.ico'), Buffer.concat([hdr, buf]));
  app.quit();
});
