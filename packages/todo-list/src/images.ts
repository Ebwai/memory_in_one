export const TODO_IMAGE_LIMIT = 9;
export const TODO_IMAGE_MAX_BYTES = 20_000_000;
export const TODO_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"] as const;
export const TODO_IMAGE_ID = /^[a-f0-9]{64}$/;

export function todoImageIds(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > TODO_IMAGE_LIMIT ||
      value.some(id => typeof id !== "string" || !TODO_IMAGE_ID.test(id)) ||
      new Set(value).size !== value.length) {
    throw new Error("待办图片列表无效。");
  }
  return value as string[];
}

export function validateTodoImage(type: string, bytes: Uint8Array): void {
  if (bytes.length === 0 || bytes.length > TODO_IMAGE_MAX_BYTES) throw new Error("图片为空或超过 20 MB。");
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  const valid = type === "image/jpeg" && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ||
    type === "image/png" && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte) ||
    type === "image/webp" && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP" &&
      (ascii(12, 16) !== "VP8X" || (bytes[20]! & 2) === 0) ||
    (type === "image/heic" || type === "image/heif") && ascii(4, 8) === "ftyp" &&
      ["heic", "heix", "mif1"].includes(ascii(8, 12));
  if (!valid) throw new Error("无法识别静态图片格式。");
}
