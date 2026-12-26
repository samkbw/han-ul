// Canvas는 Chromium에서 실행되며, 배율마다 실제 크기의 PNG를 만든다.
export const badgeScales = [1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4] as const

export function badgeCanvasScript(text: string, icon: string): string {
  return ` (async () => {
    const text = ${JSON.stringify(text)};
    const icon = new Image();
    icon.src = ${JSON.stringify(icon)};
    await icon.decode();
    await document.fonts.load('400 10px "Segoe UI"');
    const draw = (scale, tray) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 16 * scale;
      const ctx = canvas.getContext('2d');
      ctx.scale(scale, scale);
      if (tray) ctx.drawImage(icon, 0, 0, 16, 16);
      const wide = text.length > 1;
      const height = tray ? 11 : (wide ? 12 : 16);
      const width = wide ? (tray ? 14 : 16) : height;
      const x = tray ? 16 - width : (16 - width) / 2;
      const y = tray ? 16 - height : (16 - height) / 2;
      ctx.fillStyle = '#c42b1c';
      ctx.beginPath();
      ctx.roundRect(x, y, width, height, height / 2);
      ctx.fill();
      // 미니 창 방 목록 안 읽음 배지와 같게: 보통 굵기, 글자는 배지 높이의 약 60%
      ctx.font = '400 ' + (tray ? (wide ? 6.5 : 7) : (wide ? 8.5 : 9.5)) + 'px "Segoe UI", sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      const metrics = ctx.measureText(text);
      const baseline = y + (height + metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
      ctx.fillText(text, x + width / 2, baseline, width - 2);
      return canvas.toDataURL('image/png');
    };
    return ${JSON.stringify(badgeScales)}.map(scale => ({ scale, tray: draw(scale, true), overlay: draw(scale, false) }));
  })()`
}
