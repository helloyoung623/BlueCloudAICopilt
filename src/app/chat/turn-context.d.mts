import type { Message } from './types'
import type { ChatTurn } from '../agent-client'
export type ContextScope = { owner: string | null; demo: boolean; projectId: number | null; conversationId: number }
export type HistoryNote = { kind: string; index: number; text: string }
export function sameContext(a: ContextScope, b: ContextScope): boolean
export function historyTurns(source: Message[], scope: ContextScope, scheduled?: boolean): ChatTurn[]
export function packTurns(turns: ChatTurn[], question: string): { messages: ChatTurn[]; summary?: HistoryNote[] }
export function removeContextMessage(messages: Message[], index: number): Message[]
