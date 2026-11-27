const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('overlayAPI', {
  setIgnore: (v) => ipcRenderer.send('ov:ignore', !!v), // true면 마우스가 아래 화면으로 통과(카드 모서리 바깥)
  hide: () => ipcRenderer.send('ov:hide'),
  begin: (mode) => ipcRenderer.send('ov:begin', mode), // 'move' 또는 크기 조절 방향(n,s,e,w,ne,nw,se,sw)
  track: () => ipcRenderer.send('ov:track'),
  end: () => ipcRenderer.send('ov:end'),
  fold: (v) => ipcRenderer.send('ov:fold', !!v),
  hand: (p) => ipcRenderer.send('ov:hand', p || {}), // 핸드아웃 창에 보여 줄 핸드아웃을 알린다({id, pin})
  handVisible: (v) => ipcRenderer.send('ov:handvis', !!v), // 핸드아웃 창이 스스로 보이기/숨기기를 요청
  drag: (p) => ipcRenderer.send('ov:drag', p || {}), // 핸드아웃 이미지를 파일로 끌기 시작({name, data:dataURL})
  onHand: (cb) => ipcRenderer.on('ov:hand', (_e, p) => cb(p)),
});
