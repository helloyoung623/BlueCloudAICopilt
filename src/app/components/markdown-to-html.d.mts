export function markdownToHtml(src: string): string;
export function markdownInlineToHtml(src: string): string;
export function hasInlineMarkdown(src: string): boolean;
export function hasMarkdownBlockStructure(src: string): boolean;
export function hasMarkdownStructure(src: string): boolean;
export function markdownTableAt(lines: string[], i: number): {head:string[];sep:string[];rows:string[][];end:number} | null;
export function mapFencedCode(src: string, transform: (block: string, lang: string) => string): string;
export function mapInlineCode(src: string, transform: (block: string) => string): string;
