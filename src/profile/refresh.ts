import type { PrismaService } from '../prisma/prisma.service';
import { addDays, ageOn, dayRange, localDate } from '../common/dates';
import { CALIBRATION_WINDOW_DAYS, calibrate } from './calibration';
import { ACTIVITY_FACTOR, bmr, computeTargets, type Targets } from './targets';

/** A calibration that moves the target less than this is day-to-day noise, not progress. */
export const MIN_CALIBRATION_CHANGE = 150;

/**
 * Inputs for the user's targets right now: latest weight and the latest body-fat reading,
 * whatever their date. Null when there is no profile or no weight yet.
 */
export async function currentTargets(prisma: PrismaService, userId: string, today: string) {
  const [profile, weight, comp] = await Promise.all([
    prisma.profile.findUnique({ where: { userId } }),
    prisma.weightLog.findFirst({ where: { userId }, orderBy: { date: 'desc' } }),
    prisma.weightLog.findFirst({ where: { userId, bodyFatPct: { not: null } }, orderBy: { date: 'desc' } }),
  ]);
  if (!profile || !weight) return null;
  const targets: Targets = computeTargets({
    sex: profile.sex,
    age: ageOn(profile.birthDate, today),
    heightCm: profile.heightCm,
    weightKg: weight.weightKg,
    activityLevel: profile.activityLevel,
    goal: profile.goal,
    bodyFatPct: comp?.bodyFatPct ?? null,
    tdeeAdjust: profile.tdeeAdjustKcal,
  });
  return { profile, weightKg: weight.weightKg, bodyFatPct: comp?.bodyFatPct ?? null, targets };
}

/**
 * Progressive targets: called after every weigh-in, so calories and macros follow the body
 * down. Targets the user set by hand are left alone.
 */
export async function refreshTargets(prisma: PrismaService, userId: string, fromScratch = false) {
  const now = await currentTargets(prisma, userId, new Date().toISOString().slice(0, 10));
  if (!now || now.profile.targetsOverridden) return;
  const t = now.targets;
  // While losing, a weigh-in only ever lowers the target: a smaller deficit as body fat falls
  // must not push calories back up. Saving the profile or calibrating recomputes from scratch.
  const losing = now.profile.goal === 'lose' || now.profile.goal === 'recomp';
  if (!fromScratch && losing && t.calories > now.profile.targetCalories) return;
  await prisma.profile.update({
    where: { userId },
    data: {
      targetCalories: t.calories,
      targetProteinG: t.proteinG,
      targetCarbsG: t.carbsG,
      targetFatG: t.fatG,
    },
  });
}

/** Real energy use from the last 28 days of logged meals and weigh-ins. */
export async function calibrationFor(prisma: PrismaService, userId: string, timeZone: string) {
  const today = localDate(timeZone);
  const from = addDays(today, -CALIBRATION_WINDOW_DAYS);
  const start = dayRange(from, timeZone).start;
  const end = dayRange(today, timeZone).start;

  const [profile, meals, burn, weights, latest, comp] = await Promise.all([
    prisma.profile.findUnique({ where: { userId } }),
    prisma.meal.findMany({
      where: { userId, status: 'confirmed', eatenAt: { gte: start, lt: end } },
      select: { eatenAt: true, totalCalories: true },
    }),
    prisma.exerciseLog.aggregate({
      where: { userId, performedAt: { gte: start, lt: end } },
      _sum: { caloriesBurned: true },
    }),
    prisma.weightLog.findMany({
      where: { userId, date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${today}T00:00:00Z`) } },
      select: { date: true, weightKg: true },
    }),
    prisma.weightLog.findFirst({
      where: { userId, date: { lte: new Date(`${today}T00:00:00Z`) } },
      orderBy: { date: 'desc' },
    }),
    prisma.weightLog.findFirst({ where: { userId, bodyFatPct: { not: null } }, orderBy: { date: 'desc' } }),
  ]);
  if (!profile) return 'no_profile' as const;
  if (!latest) return 'no_weight' as const;

  const perDay = new Map<string, number>();
  for (const m of meals) {
    const d = localDate(timeZone, m.eatenAt);
    perDay.set(d, (perDay.get(d) ?? 0) + m.totalCalories);
  }
  const startMs = Date.parse(`${from}T00:00:00Z`);
  const age = ageOn(profile.birthDate, today);
  const formulaTdee =
    bmr({ sex: profile.sex, age, heightCm: profile.heightCm, weightKg: latest.weightKg }) *
    ACTIVITY_FACTOR[profile.activityLevel];

  const result = calibrate({
    targetFor: (tdeeAdjust) =>
      computeTargets({
        sex: profile.sex,
        age,
        heightCm: profile.heightCm,
        weightKg: latest.weightKg,
        activityLevel: profile.activityLevel,
        goal: profile.goal,
        bodyFatPct: comp?.bodyFatPct ?? null,
        tdeeAdjust,
      }).calories,
    formulaTdee,
    currentTarget: profile.targetCalories,
    dailyIntake: [...perDay.values()],
    burnTotal: burn._sum.caloriesBurned ?? 0,
    weights: weights.map((w) => ({ day: (w.date.getTime() - startMs) / 86400000, kg: w.weightKg })),
  });
  return { ...result, auto: !profile.targetsOverridden };
}

/**
 * Daily update, run on the first visit of the day: the target follows the latest weight and
 * body fat, and when 28 days of real progress show a clearly different energy use (150 kcal
 * or more on the target) that correction is taken in too. Hand-set targets are left alone.
 * Always writes, so profile.updatedAt marks the day as done.
 */
export async function dailyTargets(prisma: PrismaService, userId: string, timeZone: string) {
  const profile = await prisma.profile.findUnique({ where: { userId } });
  if (!profile || profile.targetsOverridden) return;
  const cal = await calibrationFor(prisma, userId, timeZone);
  if (
    typeof cal === 'object' &&
    cal.status === 'ready' &&
    Math.abs(cal.suggestedCalories - profile.targetCalories) >= MIN_CALIBRATION_CHANGE
  ) {
    await prisma.profile.update({ where: { userId }, data: { tdeeAdjustKcal: cal.tdeeAdjust } });
    await refreshTargets(prisma, userId, true);
  } else {
    await refreshTargets(prisma, userId);
  }
  await prisma.profile.update({ where: { userId }, data: { updatedAt: new Date() } });
}
