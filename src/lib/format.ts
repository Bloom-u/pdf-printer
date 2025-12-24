import type { PrintSettings } from "./types";

export const formatSettingsSummary = (settings: PrintSettings) => {
  const scaleLabel =
    settings.scale === "actual"
      ? "原始"
      : settings.scale === "shrink"
        ? "仅缩小"
        : "适合";
  const parts = [
    `${settings.copies}份`,
    settings.duplex === "double" ? "双面" : "单面",
    settings.color === "bw" ? "黑白" : "彩色",
    settings.paper || "A4",
    scaleLabel,
  ];
  if (settings.rangeMode === "custom" && settings.range) {
    parts.push(settings.range);
  }
  return parts.join(" / ");
};

export const jobStateLabel = (state: string) => {
  switch (state) {
    case "pending":
      return "排队中";
    case "processing":
      return "打印中";
    case "completed":
      return "已完成";
    case "stopped":
      return "已暂停";
    case "canceled":
      return "已取消";
    case "aborted":
      return "已失败";
    case "not_found":
      return "已提交";
    default:
      return "未知";
  }
};
