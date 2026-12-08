/** The ONE journey as a tiny state machine (pure, unit-tested). Steps: 1 confirm, 2 quantity, 3 review, 4 authorise, 5 receipt. */
export type StepId = 1 | 2 | 3 | 4 | 5;
export const STEP_TITLES: Record<StepId, string> = {
  1: 'Confirm the strategy',
  2: 'Choose the quantity',
  3: 'Review',
  4: 'Authorise',
  5: 'Receipt',
};
export const STEP_IDS: StepId[] = [1, 2, 3, 4, 5];

export interface JourneyState {
  step: StepId;
  confirmed: boolean;
  optionId: string | null;
}
export type JourneyAction =
  | { type: 'confirm'; value: boolean }
  | { type: 'choose'; optionId: string }
  | { type: 'next' }
  | { type: 'back' }
  | { type: 'authorised' }
  | { type: 'reset' };

export const initialJourney: JourneyState = { step: 1, confirmed: false, optionId: null };

/** Whether the primary action of the current step may proceed. Step 4 advances only through `authorised`. */
export function canAdvance(s: JourneyState): boolean {
  switch (s.step) {
    case 1:
      return s.confirmed;
    case 2:
      return s.optionId !== null;
    case 3:
      return s.confirmed && s.optionId !== null;
    default:
      return false;
  }
}

export function journeyReducer(s: JourneyState, a: JourneyAction): JourneyState {
  switch (a.type) {
    case 'confirm':
      // Withdrawing the confirmation sends the user back to step 1: nothing downstream may stand on it.
      return a.value ? { ...s, confirmed: true } : { step: 1, confirmed: false, optionId: null };
    case 'choose':
      return s.step === 2 ? { ...s, optionId: a.optionId } : s;
    case 'next':
      return canAdvance(s) ? { ...s, step: (s.step + 1) as StepId } : s;
    case 'back':
      // The receipt is final: from step 5 the only way out is `reset`.
      return s.step > 1 && s.step < 5 ? { ...s, step: (s.step - 1) as StepId } : s;
    case 'authorised':
      return s.step === 4 && s.confirmed && s.optionId !== null ? { ...s, step: 5 } : s;
    case 'reset':
      return initialJourney;
  }
}
