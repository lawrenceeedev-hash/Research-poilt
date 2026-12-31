export const EDITION_TYPES: Record<string, string> = {
  journal: "期刊",
  conference: "会议",
  preprint: "预印本",
  unknown: "待核实",
  accepted: "已接收",
};

export const ENTRY_KINDS: Record<string, string> = {
  goal: "研究目标",
  hypothesis: "核心假设",
  experiment: "实验记录",
  observation: "观察与问题",
  contribution: "阶段成果",
  decision: "方向决策",
  interpretation: "分析判断",
  review: "阅读总结",
};

export const TIER_LABELS: Record<string, string> = {
  must_read: "必读",
  classic: "经典高引",
  high: "高价值",
  standard: "一般",
};

export const SCORE_LABELS: Record<string, string> = {
  novelty: "创新性 (35%)",
  rigor: "真实严谨 (30%)",
  usefulness: "领域价值 (20%)",
  reproduction: "可复现性 (15%)",
};

export const READ_STATES = ["未读", "待读", "在读", "已读", "已复现", "忽略"];

export function fmtTime(s = "") {
  return s ? s.replace("T", " ").slice(0, 16) : "";
}

export function fmtDate(s = "") {
  return s ? s.slice(0, 10) : "日期待核";
}

export function baseName(s = "") {
  return s.split(/[\\/]/).pop() || s;
}

export function parseForm(form: HTMLFormElement) {
  return Object.fromEntries(new FormData(form).entries());
}
