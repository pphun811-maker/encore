/**
 * Crop an uploaded cover data URL to a centered square JPEG.
 * QQ Music's playlist cover upload (PutImage) expects a square JPEG like the web editor sends.
 */
export function toSquareJpegDataUrl(dataUrl: string, size = 500): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const width = img.naturalWidth || img.width;
        const height = img.naturalHeight || img.height;
        const side = Math.min(width, height);
        if (!side) {
          reject(new Error("无效图片"));
          return;
        }
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("无法创建画布"));
          return;
        }
        ctx.drawImage(
          img,
          (width - side) / 2,
          (height - side) / 2,
          side,
          side,
          0,
          0,
          size,
          size,
        );
        resolve(canvas.toDataURL("image/jpeg", 0.9));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    img.onerror = () => reject(new Error("图片加载失败"));
    img.src = dataUrl;
  });
}
