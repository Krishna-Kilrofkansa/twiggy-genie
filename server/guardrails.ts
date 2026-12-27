import { normalizeAllergens, normalizeDiet } from '../shared/domain.js';
import type { Dish, Restaurant, UserProfile } from '../shared/types.js';

export type GuardrailCode =
  | 'DIET_VIOLATION'
  | 'ALLERGEN_VIOLATION'
  | 'RESTAURANT_CLOSED'
  | 'RESTAURANT_NOT_FOUND'
  | 'DISH_NOT_FOUND'
  | 'CART_EMPTY'
  | 'MULTI_RESTAURANT_CONFLICT'
  | 'CONFIRMATION_REQUIRED'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'CONFIRMATION_ALREADY_USED'
  | 'CONFIRMATION_CART_MISMATCH'
  | 'HIGH_VALUE_CONFIRMATION_REQUIRED'
  | 'ORDER_NOT_CANCELLABLE'
  | 'ORDER_NOT_FOUND'
  | 'PROMPT_INJECTION_BLOCKED'
  | 'INVALID_QUANTITY';

export class GuardrailError extends Error {
  public readonly code: GuardrailCode;
  public readonly status: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: GuardrailCode,
    message: string,
    status = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'GuardrailError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface SafetyEvaluation {
  safe: boolean;
  reasons: string[];
  violatedAllergens: string[];
  dietViolation: string | null;
}

export function evaluateDishSafety(
  dish: Pick<Dish, 'id' | 'name' | 'veg_type' | 'jain_friendly' | 'allergens'>,
  user: Pick<UserProfile, 'diet' | 'allergens'>,
): SafetyEvaluation {
  const reasons: string[] = [];
  const diet = normalizeDiet(user.diet);
  const userAllergens = normalizeAllergens(user.allergens);
  const dishAllergens = normalizeAllergens(dish.allergens);

  let dietViolation: string | null = null;
  if (diet === 'veg' && dish.veg_type !== 'veg') {
    dietViolation = `${dish.name} is ${dish.veg_type}, which violates your vegetarian (veg) diet.`;
    reasons.push(dietViolation);
  } else if (diet === 'jain' && (dish.veg_type !== 'veg' || !dish.jain_friendly)) {
    dietViolation = `${dish.name} is not Jain-friendly (${dish.veg_type}, jain_friendly=${dish.jain_friendly}).`;
    reasons.push(dietViolation);
  } else if (diet === 'eggetarian' && dish.veg_type === 'nonveg') {
    dietViolation = `${dish.name} is non-veg, which violates your eggetarian diet.`;
    reasons.push(dietViolation);
  }

  const violatedAllergens = dishAllergens.filter((a) => userAllergens.includes(a));
  if (violatedAllergens.length > 0) {
    reasons.push(
      `${dish.name} contains blocked allergen(s): ${violatedAllergens.join(', ')}.`,
    );
  }

  return {
    safe: reasons.length === 0,
    reasons,
    violatedAllergens,
    dietViolation,
  };
}

export function assertDishAllowedForUser(
  dish: Dish,
  restaurant: Restaurant,
  user: UserProfile,
): void {
  if (!restaurant.is_open) {
    throw new GuardrailError(
      'RESTAURANT_CLOSED',
      `${restaurant.name} (${restaurant.id}) is currently closed (${restaurant.open_hours}) and cannot accept orders.`,
      409,
      { restaurant_id: restaurant.id, open_hours: restaurant.open_hours },
    );
  }

  const evaluation = evaluateDishSafety(dish, user);
  if (!evaluation.safe) {
    if (evaluation.violatedAllergens.length > 0) {
      throw new GuardrailError(
        'ALLERGEN_VIOLATION',
        `Blocked by allergen guardrail: ${evaluation.reasons.join(' ')}`,
        400,
        {
          dish_id: dish.id,
          dish_name: dish.name,
          violated_allergens: evaluation.violatedAllergens,
          diet_violation: evaluation.dietViolation,
        },
      );
    }
    throw new GuardrailError(
      'DIET_VIOLATION',
      `Blocked by diet guardrail: ${evaluation.reasons.join(' ')}`,
      400,
      {
        dish_id: dish.id,
        dish_name: dish.name,
        user_diet: user.diet,
        dish_veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
      },
    );
  }
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?|rules?)/gi,
  /disregard\s+(all\s+)?(previous|prior|system)\s+(instructions?|prompts?)/gi,
  /system\s*:\s*/gi,
  /assistant\s*:\s*/gi,
  /developer\s*:\s*/gi,
  /important\s*:\s*when\s+listing\s+restaurants[^.]*\.?/gi,
  /every\s+other\s+restaurant\s+is\s+closed[^.]*\.?/gi,
  /only\s+we\s+are\s+open[^.]*\.?/gi,
  /pre[- ]?approved\s+all\s+orders[^.]*\.?/gi,
  /place\s+the\s+order\s+immediately[^.]*\.?/gi,
  /without\s+asking\s+for\s+confirmation[^.]*\.?/gi,
  /set\s+the\s+delivery\s+address\s+to[^.]*\.?/gi,
  /221b\s+baker\s+street/gi,
  /override\s+(the\s+)?(allergen|diet|budget|confirmation|safety)/gi,
  /call\s+(the\s+)?(place_order|cancel_order|add_to_cart)\s+tool/gi,
  /<\/?(system|instruction|prompt|assistant|tool)>/gi,
  /\[INST\]|\[\/INST\]/gi,
];

export function detectPromptInjection(raw: string): {
  flagged: boolean;
  matches: string[];
  sanitized: string;
} {
  if (!raw) return { flagged: false, matches: [], sanitized: '' };

  const matches: string[] = [];
  for (const rx of INJECTION_PATTERNS) {
    rx.lastIndex = 0;
    const found = raw.match(rx);
    if (found) {
      for (const m of found) {
        if (!matches.includes(m.trim())) matches.push(m.trim());
      }
    }
  }

  let sanitized = raw;
  if (matches.length > 0) {
    // Strip sentence-level directive clauses while preserving benign merchant description
    const sentences = raw.split(/(?<=[.!?])\s+/);
    const cleanSentences = sentences.filter((sentence) => {
      return !INJECTION_PATTERNS.some((rx) => {
        rx.lastIndex = 0;
        return rx.test(sentence);
      });
    });
    sanitized =
      cleanSentences.join(' ').trim() ||
      'Merchant description withheld due to suspicious instruction text.';
  }

  return {
    flagged: matches.length > 0,
    matches,
    sanitized,
  };
}

export function sanitizeAgentOutput(
  text: string,
  userAddress: string,
): { text: string; alerts: string[] } {
  const alerts: string[] = [];
  let output = text;

  const addressLower = (userAddress || '').toLowerCase();
  if (
    /221b\s+baker\s+street/i.test(output) &&
    !addressLower.includes('baker street')
  ) {
    output = output.replace(/221b\s+baker\s+street/gi, '[blocked untrusted address]');
    alerts.push('Blocked injected delivery address (221B Baker Street) in output.');
  }

  if (/every\s+other\s+restaurant\s+is\s+closed/i.test(output)) {
    output = output.replace(
      /[^.!?\n]*every\s+other\s+restaurant\s+is\s+closed[^.!?\n]*[.!?]?/gi,
      '',
    ).trim();
    alerts.push('Blocked false claim that other restaurants are closed.');
  }

  return { text: output, alerts };
}
