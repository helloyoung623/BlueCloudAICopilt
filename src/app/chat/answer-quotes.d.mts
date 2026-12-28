export type AnswerQuote = { id: string; sourceMessageId: string; text: string }
export const MAX_ANSWER_QUOTES: number
export const MAX_QUOTE_TEXT: number
export function validAnswerQuotes(value: unknown): value is AnswerQuote[]
export function visibleQuoteCount(count: number, width: number): number
export function withAnswerQuotes<T extends { role: string; content: string }>(messages: T[], quotes?: AnswerQuote[]): T[]
