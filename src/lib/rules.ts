import type { Rule } from '../types';
import { normalize } from './text';

export interface RuleInput {
  description: string;
  counterparty?: string;
  amount: number;
}

export function ruleMatches(rule: Rule, input: RuleInput): boolean {
  if (!rule.active) return false;
  if (rule.direction === 'expense' && input.amount >= 0) return false;
  if (rule.direction === 'income' && input.amount <= 0) return false;
  const pattern = normalize(rule.pattern);
  if (!pattern) return false;
  const desc = normalize(input.description);
  const cp = normalize(input.counterparty);
  const text = rule.field === 'description' ? desc : rule.field === 'counterparty' ? cp : `${desc} ${cp}`.trim();
  switch (rule.matchType) {
    case 'equals':
      return text === pattern;
    case 'startsWith':
      return text.startsWith(pattern);
    default:
      return text.includes(pattern);
  }
}

/** Zwraca pierwszą pasującą regułę (najmniejszy priorytet = najważniejsza). */
export function findRule(rules: Rule[], input: RuleInput): Rule | undefined {
  const sorted = [...rules].sort((a, b) => a.priority - b.priority);
  return sorted.find((r) => ruleMatches(r, input));
}
