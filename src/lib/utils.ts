export const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

const SUPPORTED_EXTENSIONS = ["pdf", "jpg", "jpeg", "png"];

export const isSupportedFile = (path: string) => {
  const lower = path.toLowerCase();
  return SUPPORTED_EXTENSIONS.some((ext) => lower.endsWith(`.${ext}`));
};

export const formatSize = (size?: number) => {
  if (!size || size <= 0) return "--";
  const units = ["B", "KB", "MB", "GB"];
  let value = size;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
};

export const formatError = (error: unknown) => {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return "打印失败";
  }
};
