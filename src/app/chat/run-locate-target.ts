// 自动化「执行记录」图钉的落点选择：无论记录里存的是哪条消息，都只落到这次执行的
// AI 结果消息，绝不停在发出去的那条提问上。
//
// 纯函数，不依赖 DOM / React，浏览器和 Node 单测都能直接跑。调用方把消息行整理成
// RunLocateRow（index + 是不是用户气泡 + 是不是 AI 结果 + 可见文本）传进来即可。

export type RunLocateRow = {
  index: number;
  isUser: boolean;
  isResult: boolean;
  text: string;
};

export type RunLocateTargetOptions = {
  // 记录里存的落点；老数据可能指到用户提问或执行过程，需要往前找到结果消息。
  messageIndex?: number;
  // 记录正文（这次执行结果的单行预览），用于索引漂移后按正文兜底。
  resultText?: string;
  // 任务指令，用于按「发出去的提问」找到它后面那条 AI 回复。
  sentText?: string;
};

/** 从 start 起（含）找第一条 AI 结果消息。 */
function nextResult(rows: readonly RunLocateRow[], start: number): number | null {
  for (let i = start; i < rows.length; i++) {
    if (rows[i].isResult) return rows[i].index;
  }
  return null;
}

/**
 * 选出图钉应该定位到的消息索引；找不到任何 AI 结果消息时返回 null（不定位，绝不退回提问）。
 */
export function pickRunResultIndex(rows: readonly RunLocateRow[], options: RunLocateTargetOptions): number | null {
  // 1) 记录里的精确落点：本来就是结果就用它；指到提问 / 过程就顺延到该轮后面的结果。
  if (options.messageIndex !== undefined) {
    const exact = rows.findIndex(row => row.index === options.messageIndex);
    if (exact >= 0) {
      if (rows[exact].isResult) return rows[exact].index;
      const following = nextResult(rows, exact + 1);
      if (following !== null) return following;
    }
  }

  // 2) 索引漂移：按结果正文从后往前找 AI 消息，文本空 / 未执行的记录不参与。
  const snippet = (options.resultText ?? "").trim().slice(0, 12);
  if (snippet) {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].isResult && rows[i].text.includes(snippet)) return rows[i].index;
    }
  }

  // 3) 老记录正文就是任务指令：先找到发出去的那条提问，再取它后面的 AI 回复。
  const sent = (options.sentText ?? "").trim().slice(0, 12);
  if (sent) {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (!rows[i].isUser || !rows[i].text.includes(sent)) continue;
      const following = nextResult(rows, i + 1);
      if (following !== null) return following;
    }
  }

  // 4) 都没有可核对的线索时，最多退回会话里最后一条 AI 结果，仍然不落到提问上。
  return nextResult(rows, 0) === null ? null : rows.reduce<number | null>((last, row) => row.isResult ? row.index : last, null);
}
