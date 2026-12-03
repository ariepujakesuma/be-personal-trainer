export type Sex = 'male' | 'female';
export type ActivityLevel = 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active';
export type Goal = 'recomp' | 'lose' | 'maintain' | 'gain';

export const ACTIVITY_FACTOR: Record<ActivityLevel, number> = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
};

/**
 * Daily deficit as a share of TDEE, by body fat: 25% at 30% fat or more, easing in a straight
 * line to 10% at 12% fat, so a lean body keeps its muscle. Female thresholds sit 8 points higher.
 */
const SHARE_MAX = 0.25;
const SHARE_MIN = 0.1;
const FAT_HIGH = 30;
const FAT_LOW = 12;
/** Without a body-fat reading, a middle deficit. */
const DEFAULT_SHARE = 0.2;
/** Recomposition keeps a smaller deficit so training can still build muscle. */
const RECOMP_MAX_SHARE = 0.2;
/** Never faster than about 1% of body weight per week. */
const MAX_LOSS_PER_WEEK = 0.01;
const KCAL_PER_KG = 7700;

export function deficitShare(goal: Goal, sex: Sex, bodyFatPct: number | null | undefined): number {
  if (goal === 'maintain') return 0;
  if (goal === 'gain') return -0.1;
  let share = DEFAULT_SHARE;
  if (bodyFatPct != null) {
    const fat = sex === 'female' ? bodyFatPct - 8 : bodyFatPct;
    const t = Math.min(1, Math.max(0, (fat - FAT_LOW) / (FAT_HIGH - FAT_LOW)));
    share = Math.round((SHARE_MIN + t * (SHARE_MAX - SHARE_MIN)) * 1000) / 1000;
  }
  return goal === 'recomp' ? Math.min(share, RECOMP_MAX_SHARE) : share;
}

const PROTEIN_G_PER_KG: Record<Goal, number> = {
  recomp: 1.8,
  lose: 1.8,
  maintain: 1.6,
  gain: 1.8,
};
/** With body fat known, protein follows lean mass, so a heavy body does not inflate it. */
const PROTEIN_G_PER_KG_LEAN = 2.2;

const FAT_SHARE = 0.25;
export const MIN_CALORIES: Record<Sex, number> = { male: 1500, female: 1200 };

export interface TargetInput {
  sex: Sex;
  age: number;
  heightCm: number;
  weightKg: number;
  activityLevel: ActivityLevel;
  goal: Goal;
  /** Latest reading; makes the deficit and protein follow body composition. */
  bodyFatPct?: number | null;
  /** Calibration: real energy use minus the formula, from logged intake and weight. */
  tdeeAdjust?: number;
}

export interface Targets {
  bmr: number;
  tdee: number;
  /** Deficit as a share of TDEE (0.25 = 25%); negative is a surplus. */
  deficitShare: number;
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

/** Mifflin-St Jeor BMR. */
export function bmr({
  sex,
  age,
  heightCm,
  weightKg,
}: Pick<TargetInput, 'sex' | 'age' | 'heightCm' | 'weightKg'>) {
  const base = 10 * weightKg + 6.25 * heightCm - 5 * age;
  return base + (sex === 'male' ? 5 : -161);
}

/**
 * Daily targets that move with the body: recomputed whenever weight or body fat is logged,
 * so calories come down as weight drops and the deficit eases as body fat falls.
 */
export function computeTargets(input: TargetInput): Targets {
  const b = bmr(input);
  const tdee = b * ACTIVITY_FACTOR[input.activityLevel] + (input.tdeeAdjust ?? 0);
  const share = deficitShare(input.goal, input.sex, input.bodyFatPct);
  const maxDeficit = (input.weightKg * MAX_LOSS_PER_WEEK * KCAL_PER_KG) / 7;
  const deficit = Math.min(tdee * share, maxDeficit);
  const calories = Math.max(MIN_CALORIES[input.sex], Math.round((tdee - deficit) / 10) * 10);
  const lean = input.bodyFatPct == null ? null : input.weightKg * (1 - input.bodyFatPct / 100);
  const proteinG = Math.round(
    lean != null ? lean * PROTEIN_G_PER_KG_LEAN : input.weightKg * PROTEIN_G_PER_KG[input.goal],
  );
  const fatG = Math.round((calories * FAT_SHARE) / 9);
  const carbsG = Math.max(0, Math.round((calories - proteinG * 4 - fatG * 9) / 4));
  return {
    bmr: Math.round(b),
    tdee: Math.round(tdee),
    deficitShare: share,
    calories,
    proteinG,
    carbsG,
    fatG,
  };
}
