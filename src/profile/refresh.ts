import type { PrismaService } from '../prisma/prisma.service';
import { ageOn } from '../common/dates';
import { computeTargets, type Targets } from './targets';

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
