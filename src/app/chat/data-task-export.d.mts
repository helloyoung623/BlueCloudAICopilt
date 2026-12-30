export function requestsDataMarkdownFile(text: unknown): boolean;
export function hasExplicitDataArray(text: unknown): boolean;
type LocatorInput = { text: string; owner?: string | null; demo: boolean; operationUnconfirmed?: boolean; conversationId: number; operationId: string };
type Locator = { conversationId: number; operationId: string };
export function dataTaskExportRequest(input: LocatorInput): Locator | undefined;
export function dataTaskOperationRequest(input: LocatorInput & { structuredData?: boolean }): Locator | undefined;
