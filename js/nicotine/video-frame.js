// Preserve the tested camera’s aspect ratio, including native window decorations.
export function fitVideoFrame(width, height, previousWidth, previousHeight, extraWidth, extraHeight, ratio = 16 / 9) {
    if (!ratio) return [width, height];
    if (Math.abs(width - previousWidth) >= Math.abs(height - previousHeight) * ratio) {
      height = Math.round((width - extraWidth) / ratio) + extraHeight;
    } else {
      width = Math.round((height - extraHeight) * ratio) + extraWidth;
    }
    return [width, height];
  }
