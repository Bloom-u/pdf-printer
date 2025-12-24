export type FileItem = {
  id: string;
  name: string;
  path: string;
  status: "pending" | "printing" | "success" | "failed";
  size?: number;
  error?: string;
};

export type PrinterInfo = {
  name: string;
  isDefault: boolean;
};

export type PrintSettings = {
  copies: number;
  duplex: "single" | "double";
  paper: string;
  color: "color" | "bw";
  scale: "fit" | "actual" | "shrink";
  rangeMode: "all" | "custom";
  range?: string;
};

export type PrintJobState = {
  state: string;
};
