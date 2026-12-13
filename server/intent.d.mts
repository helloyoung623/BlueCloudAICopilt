export function detectIntent(text: string): {
  mode: 'workbench' | 'ppt' | 'automation' | 'research' | 'chat'
  reason: string
}
